/**
 * agenta-otel turns Pi lifecycle events into OpenTelemetry spans. Runner tracing may
 * export through HTTP; Pi injects a serialized-byte transport so the runner owns export.
 *
 * This is the service build of the WP-1 POC extension
 * (docs/design/agent-workflows/scratch/wp-1-pi-tracing/poc/agenta-otel.ts). It keeps the
 * span tree and the load-bearing attribute choices identical, and adds three
 * things the service needs that the single-run POC did not:
 *
 *   1. Per-run state. The POC kept span state in module globals because it ran one
 *      prompt at a time. The service may drive several runs in one process (the
 *      HTTP sidecar), so all per-run state lives in the closure returned by
 *      `createAgentaOtel`. The shared tracer/provider/exporters stay module-level.
 *   2. Cross-boundary trace context. The caller (the Agenta Python service) passes a
 *      W3C `traceparent`. When present, `invoke_agent` is started as a CHILD of that
 *      remote span, so the whole agent run joins the same trace as the `/invoke`
 *      request — the agent's work becomes part of the response trace, the way
 *      completion/chat nest their LLM spans under the workflow span.
 *   3. Per-run export destination. Runner tracing can supply an HTTP endpoint and
 *      authorization provider. Pi supplies only a serialized-byte transport, so no
 *      endpoint or export credential crosses into the Pi process.
 *
 * Span tree (per user prompt), unchanged from the POC:
 *   invoke_agent            (openinference.span.kind = AGENT)
 *     turn N                (CHAIN)
 *       chat <model>        (LLM)   — the provider request for that turn
 *       execute_tool <name> (TOOL)  — each tool the turn ran
 *
 * Runner HTTP fallback config (read lazily from the environment):
 *   AGENTA_API_INTERNAL_URL, AGENTA_API_URL  — fallback exporter endpoint
 *   AGENTA_CREDENTIALS                       — per-run caller credential (no static API key)
 *   OTEL_SERVICE_NAME            — resource service.name (default "pi-agent")
 */
import { createOutputBudget } from "./output-budget.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  context,
  createContextKey,
  ROOT_CONTEXT,
  trace,
  TraceFlags,
  SpanStatusCode,
  type Context,
  type Span,
  type SpanContext,
} from "@opentelemetry/api";
import { ExportResultCode } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { ProtobufTraceSerializer } from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type {
  ReadableSpan,
  SpanExporter,
  SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

import type {
  AgentEvent,
  AgentUsage,
  EmitEvent,
  ModelTokenUsage,
} from "../protocol.ts";
import { acpToolName } from "../acp-tool-name.ts";
import type { Redactor } from "../redaction.ts";
import { configuredApiBase, envApiUrl } from "../apiBase.ts";
import { logExportProblem } from "./export-diagnostics.ts";
import { createStreamTrace } from "./stream-trace.ts";

/** Machine-readable prefix on a sibling force-settle result (see TOOL_NOT_EXECUTED_PAUSED). The
 *  responder keys off this to keep the deferral out of the client-output store, and the web widget
 *  keys off it to render the sibling as deferred rather than failed. */
export const DEFERRED_NOT_EXECUTED_PREFIX = "DEFERRED_NOT_EXECUTED";

export const TOOL_NOT_EXECUTED_PAUSED = `${DEFERRED_NOT_EXECUTED_PREFIX}: paused for another approval; retry the same call if still required.`;

export const APPROVED_EXECUTION_RESULT_UNKNOWN =
  "APPROVED_EXECUTION_RESULT_UNKNOWN: the approved call started but its result was not observed before the pause ended the turn; do not assume it failed and do not retry a side-effecting call.";

/** Terminal result stamped on every open tool call when the USER stops (cancels) the turn. Unlike
 *  the pause sentinels this is a deliberate human halt, not a scheduling artifact: the call was cut
 *  off and may or may not have run, so the model must not silently retry it. Steer (stop + a new
 *  instruction) surfaces the user's guidance separately as the next turn's prompt. */
export const INTERRUPTED_BY_USER =
  "INTERRUPTED_BY_USER: the user stopped the turn before this call finished; it may not have completed. Do not retry it unless the user asks again.";

// ---------------------------------------------------------------------------
// Shared, process-wide tracing infrastructure
// ---------------------------------------------------------------------------

export type AuthorizationProvider = () => string | undefined;

/** One complete OTLP request body produced from a parent-first trace batch. */
export interface SerializedTraceBatch {
  body: Uint8Array;
  traceId: string;
  spanCount: number;
}

/** Bundle-safe destination for Pi-produced OTLP bytes, such as its atomic file publisher. */
export interface SerializedTraceBatchTransport {
  export(batch: SerializedTraceBatch): void | Promise<void>;
}

/** Where a trace's spans are shipped. The credential is read only when the batch is sent. */
interface HttpExportTarget {
  kind: "http";
  endpoint: string;
  authorization: AuthorizationProvider;
}

/** A non-network target used inside Pi to publish a standard serialized OTLP request. */
interface SerializedExportTarget {
  kind: "serialized";
  transport: SerializedTraceBatchTransport;
}

type ExportTarget = HttpExportTarget | SerializedExportTarget;

/** The target material resolved for one concrete export attempt. */
interface ResolvedExportTarget {
  endpoint: string;
  authorization?: string;
}

/** Monotonic id identifying one run's spans within a (possibly shared) trace. */
let nextRunId = 0;
function mintRunId(): string {
  return `run-${nextRunId++}`;
}

/** Context key carrying the owning run's id onto every span it starts (root and descendants). */
const RUN_ID_CONTEXT_KEY = createContextKey("agenta.otel.run_id");

function withRunId(ctx: Context, runId: string): Context {
  return ctx.setValue(RUN_ID_CONTEXT_KEY, runId);
}

function runIdOf(ctx: Context): string | undefined {
  return ctx.getValue(RUN_ID_CONTEXT_KEY) as string | undefined;
}

/**
 * traceId (hex) -> runId -> where that run's spans should be exported. A distributed trace can be
 * shared by concurrent runs (the caller's traceparent nests them all under the same trace id), and
 * two runs sharing a trace may legitimately export to DIFFERENT targets (different caller
 * endpoint/auth) — the target is a property of the RUN, not the trace. `registerRunTarget` adds a
 * run's target on start, `releaseRunTarget` removes it once that run's spans are flushed. Mirrors
 * `traceRedactors` below exactly, so the two per-trace accumulators never disagree about when a
 * trace's state is dead.
 */
const traceTargets = new Map<string, Map<string, ExportTarget>>();

function registerRunTarget(
  traceId: string,
  runId: string,
  target: ExportTarget,
): void {
  let byRun = traceTargets.get(traceId);
  if (!byRun) {
    byRun = new Map();
    traceTargets.set(traceId, byRun);
  }
  byRun.set(runId, target);
}

/** Drop one run's target from the trace's accumulator; the trace entry itself is only removed
 * once no run remains registered (a later batch from another run may still export). */
function releaseRunTarget(traceId: string, runId: string): void {
  const byRun = traceTargets.get(traceId);
  if (!byRun) return;
  byRun.delete(runId);
  if (byRun.size === 0) traceTargets.delete(traceId);
}

/** spanId (hex) -> the runId that started it, so a flushed batch can be split per run and each
 * sub-batch shipped to the target of the run that actually produced it. Entries are removed as
 * spans are consumed by flush() so this never grows unbounded. */
const spanRunIds = new Map<string, string>();

/**
 * traceId (hex) -> the deny-set of every RUN currently registered on that trace. A distributed
 * trace can be shared by concurrent runs (the caller's traceparent nests them all under the same
 * trace id), so this is an accumulator, not a single slot: `registerRunRedactor` adds a run's
 * redactor on start, `releaseRunRedactor` removes it once that run's spans are flushed. A flush
 * applies every redactor still registered for the trace, and the trace entry is only dropped once
 * the registered set is empty — never on the first flush.
 */
const traceRedactors = new Map<string, Set<Redactor>>();

function registerRunRedactor(traceId: string, redactor: Redactor): void {
  let set = traceRedactors.get(traceId);
  if (!set) {
    set = new Set();
    traceRedactors.set(traceId, set);
  }
  set.add(redactor);
}

/** Drop one run's redactor from the trace's accumulator; the trace entry itself is only
 * removed once no run remains registered (a later batch from another run may still export). */
function releaseRunRedactor(traceId: string, redactor: Redactor): void {
  const set = traceRedactors.get(traceId);
  if (!set) return;
  set.delete(redactor);
  if (set.size === 0) traceRedactors.delete(traceId);
}

/** Redact every string-valued span attribute, event attribute, and the status message in place
 * (known-value pass; sink-level, right before export — same rationale as the persist.ts sink).
 * Applies EVERY redactor registered for the trace, so overlapping runs' secrets are all caught.
 * Fail-safe: redactString/redactJson never throw. */
function redactSpan(span: ReadableSpan, redactors: Iterable<Redactor>): void {
  for (const redactor of redactors) {
    redactAttributes(span.attributes as Record<string, unknown>, redactor);
    for (const event of span.events) {
      if (event.attributes) {
        redactAttributes(event.attributes as Record<string, unknown>, redactor);
      }
    }
    const status = span.status as { message?: string };
    if (typeof status.message === "string") {
      status.message =
        redactor.redactString(status.message, "spans") ?? status.message;
    }
  }
}

function redactAttributes(
  attrs: Record<string, unknown>,
  redactor: Redactor,
): void {
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === "string") {
      attrs[key] = redactor.redactString(value, "spans");
    } else if (
      Array.isArray(value) &&
      value.every((v) => typeof v === "string")
    ) {
      attrs[key] = value.map((v) => redactor.redactString(v, "spans"));
    }
  }
}

interface ExporterCacheEntry {
  authorization?: string;
  exporter: OTLPTraceExporter;
  activeExports: number;
  retired: boolean;
  shutdown?: Promise<void>;
}

/** Cache the current exporter per endpoint and retire it safely when the credential rotates. */
const exporterCache = new Map<string, ExporterCacheEntry>();
/** Only retired exporters with an active request remain here, so rotation cannot grow it unbounded. */
const retiringExporters = new Set<ExporterCacheEntry>();

function shutdownExporter(entry: ExporterCacheEntry): Promise<void> {
  entry.shutdown ??= entry.exporter.shutdown();
  return entry.shutdown;
}

function retireExporter(entry: ExporterCacheEntry): void {
  entry.retired = true;
  if (entry.activeExports === 0) {
    void shutdownExporter(entry).catch(() => {});
    return;
  }
  retiringExporters.add(entry);
}

function completeExport(entry: ExporterCacheEntry): void {
  entry.activeExports -= 1;
  if (!entry.retired || entry.activeExports !== 0) return;
  retiringExporters.delete(entry);
  void shutdownExporter(entry).catch(() => {});
}

function getExporter(target: ResolvedExportTarget): ExporterCacheEntry {
  const cached = exporterCache.get(target.endpoint);
  if (cached && cached.authorization === target.authorization) return cached;

  const entry: ExporterCacheEntry = {
    authorization: target.authorization,
    exporter: new OTLPTraceExporter({
      url: target.endpoint,
      headers: target.authorization
        ? { Authorization: target.authorization }
        : {},
      timeoutMillis: 10_000,
    }),
    activeExports: 0,
    retired: false,
  };
  if (cached) retireExporter(cached);
  exporterCache.set(target.endpoint, entry);
  return entry;
}

const CLOUD_API_BASE = "https://cloud.agenta.ai/api";

/** Fallback target from env, used when a trace was started without an explicit one. */
function defaultTarget(): HttpExportTarget {
  // Internal direct hop first, then the public `.../api` base, then cloud.
  const base =
    configuredApiBase()?.replace(/\/+$/, "") || CLOUD_API_BASE;
  // The per-run caller credential rides the request (each explicit trace target carries its own
  // authorization; Pi's runner-owned exporter receives it only at send time). The runner holds no static
  // platform key: it must not carry an `AGENTA_API_KEY` a local harness could read from /proc and
  // reuse (interface.md section 2). The scheme-tagged ephemeral `AGENTA_CREDENTIALS` (a
  // `Secret ...` from `/check`, used verbatim) is the only fallback; absent it, `flush` skips
  // the export rather than sending Agenta an unauthenticated one (see `isAgentaIngest`).
  return {
    kind: "http",
    endpoint: `${base}/otlp/v1/traces`,
    authorization: () => process.env.AGENTA_CREDENTIALS || undefined,
  };
}

/** Add the runner's live platform credential as the fallback for a blank request credential. */
export function platformAuthorizationProvider(
  configured?: string | AuthorizationProvider,
): AuthorizationProvider {
  const configuredProvider =
    typeof configured === "function" ? configured : () => configured;
  const fallbackAuthorization = defaultTarget().authorization;
  return () => {
    const resolved = configuredProvider();
    return resolved?.trim() ? resolved : fallbackAuthorization();
  };
}

/** Resolve the trace endpoint exactly as the runner's ordinary span exporter does. */
export function resolveOtlpTraceEndpoint(endpoint?: string): string {
  return endpoint?.trim() || defaultTarget().endpoint;
}

/**
 * Does this endpoint speak Agenta's own ingest, which always requires a credential? Only there
 * is a credential-less export pointless — a caller may instead aim a run at a third-party
 * collector (a local OTel collector, Jaeger, a host behind network auth), and those accept
 * unauthenticated spans, so those must still be sent.
 *
 * Both configured bases count, not only the one `defaultTarget` picked: a run can be handed the
 * public URL while the runner's own hop is internal. The endpoint must equal one of the ingest
 * URLs a configured base serves (see `ingestUrlsForBase`), and nothing else: a third-party
 * collector may share the Agenta host behind a different proxy path.
 */
/**
 * Host names that all denote THIS deployment's own API host.
 *
 * A service running in bridge mode cannot reach the host through `localhost` — that name resolves
 * to its own container — so the SDK rewrites a configured `localhost`/`0.0.0.0` API URL to
 * `host.docker.internal` before using it (`agenta/sdk/utils/helpers.py`, `parse_url`). The endpoint
 * that then arrives on a run request names a DIFFERENT alias than the base configured here, and
 * comparing them verbatim says "this is somebody else's collector" about the deployment's own
 * ingest. The credential is withheld on that basis and every session call the runner makes comes
 * back 401 — with nothing in the message pointing at a hostname.
 *
 * Folding the aliases together does not widen who gets the credential: the endpoint must still
 * equal one of the operator-configured API bases, port and path included. Only the spelling of the
 * local host is treated as interchangeable, which is the same equivalence the SDK's rewrite asserts.
 */
const LOCAL_HOST_ALIASES = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "[::1]",
  "::1",
  "host.docker.internal",
]);

/**
 * One comparable spelling of a parsed URL: scheme, host (local aliases folded), port, and path.
 *
 * The path is passed in, so a caller can compare a base's parsed authority against a path it
 * builds itself without ever re-parsing text it assembled. See `ingestUrlsForBase`.
 */
function normalizeIngestParts(url: URL, pathname: string): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  const host = LOCAL_HOST_ALIASES.has(url.hostname)
    ? "__local__"
    : url.hostname;
  const port = url.port ? `:${url.port}` : "";
  return `${url.protocol}//${host}${port}${path}`;
}

/** One comparable spelling of a URL, or undefined when it does not parse. */
function normalizeIngestUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return normalizeIngestParts(url, url.pathname);
  } catch {
    return undefined;
  }
}

/** The path Agenta's api serves OTLP traces on, under any number of leading `/api` segments. */
const TRACE_PATH = "/otlp/v1/traces";

/**
 * Every ingest URL one configured base serves, as comparable spellings.
 *
 * `<base>/otlp/v1/traces` always counts: it is what the runner's own fallback exporter builds
 * (`defaultTarget`). A dispatched run's endpoint comes from the SDK instead, which drops a
 * trailing `/api` from the base and then appends its own (`sdks/python/agenta/sdk/utils/init.py`).
 * So a base written WITHOUT that suffix — `AGENTA_API_INTERNAL_URL=http://agenta-api:8000`, the
 * shape every compose file uses and the natural value for the Helm chart's optional
 * `agenta.apiInternalUrl` — arrives with an extra `/api` segment on the wire. Accepting only the
 * first spelling called that endpoint a third-party collector, withheld the run credential, and
 * turned session calls into HTTP 401. The api strips leading `/api` segments in a loop
 * (`api/oss/src/middlewares/prefix.py`), so both spellings reach the same route.
 *
 * A base that ALREADY ends in `/api` gets no second candidate. The SDK reproduces such a base
 * exactly, so nothing needs the extra shape, and the base's root sibling must stay foreign: a
 * shared ingress can route `/api/*` to Agenta and `/otlp/v1/traces` to somebody else's collector.
 * The api's prefix strip cannot argue otherwise, because it runs AFTER the proxy picked a backend.
 *
 * Every candidate is built from the PARSED base's authority and path, never from its raw text. A
 * textual `replace(/\/api$/, "")` turns `http://api` into `http:/`, and appending the trace path
 * to that manufactures a different host — `http://otlp/v1/traces`, which the allowlist then
 * accepts. An allowlist must never invent an origin it was not given.
 */
function ingestUrlsForBase(base: string): string[] {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return [];
  }
  const path = url.pathname.replace(/\/+$/, "");
  const paths = path.endsWith("/api")
    ? [`${path}${TRACE_PATH}`]
    : [`${path}${TRACE_PATH}`, `${path}/api${TRACE_PATH}`];
  return paths.map((candidate) => normalizeIngestParts(url, candidate));
}

export function isAgentaIngest(endpoint: string): boolean {
  const normalizedEndpoint = normalizeIngestUrl(endpoint);
  if (!normalizedEndpoint) return false;
  return configuredIngestBases().some((base) =>
    ingestUrlsForBase(base).includes(normalizedEndpoint),
  );
}

/** Hosts the platform rewrites to `host.docker.internal` before it dispatches a run. */
const BRIDGE_REWRITTEN_HOSTS = new Set(["localhost", "0.0.0.0"]);

/**
 * The same base the platform would hand a dispatched run, or undefined when it rewrites nothing.
 *
 * A self-hoster's natural `AGENTA_API_URL` is a localhost URL, but a sandboxed run cannot reach
 * the host that way from inside its own container, so the trace endpoint is rewritten to
 * `host.docker.internal` on the way out. The runner reads only the raw env value, so the
 * configured base and the endpoint it is handed can never string-match, and every run of such a
 * deployment loses its platform credential.
 *
 * The authority for that rewrite is `parse_url` in `sdks/python/agenta/sdk/utils/helpers.py`, NOT
 * the api's same-named twin in `api/oss/src/utils/helpers.py`. The endpoint on the wire is
 * `ag.tracing.otlp_url`, which the agent service derives through the SDK's copy; the api's copy
 * shapes the service URL a run is POSTed to. The two differ, and the differences are what the
 * limits below are about.
 *
 * The mirror is deliberately exact: same scheme, port, and path, and only the two hosts the
 * rewrite touches. Three things it deliberately does NOT do:
 *
 *   - `127.0.0.1` earns no alias HERE. Neither copy of `parse_url` rewrites it, so that
 *     deployment already matches its own raw base and the bridge form is a pair the platform
 *     cannot produce. It is admitted anyway, one layer up: `isAgentaIngest` folds every
 *     local-host spelling into one host (#6392), which subsumes this mirror entirely. This
 *     function is kept because it is the record of WHICH rewrite the platform actually performs,
 *     and because it names the bridge form in `configuredIngestBases()` so a rejection message
 *     lists the host the operator will see on the wire.
 *   - A scheme-less base earns no alias, because it cannot help. The SDK's `parse_url` does no
 *     scheme defaulting (unlike the api's), so a scheme-less `AGENTA_API_URL` yields an equally
 *     scheme-less ENDPOINT, which `new URL` reads as an opaque `localhost:`-scheme path. Both
 *     sides are then unparseable and no aliasing here can make them agree. Such a deployment is
 *     broken further upstream — the OTLP exporter target itself is malformed — and the fix is
 *     scheme defaulting in the SDK's `parse_url`, not a wider allowlist.
 *   - The alias is not gated on the docker network mode, even though the rewrite is: the SDK's
 *     `parse_url` rewrites only when `DOCKER_NETWORK_MODE` is exactly `bridge`, so in `host` mode
 *     (and when the var is unset) the platform dispatches the unrewritten localhost endpoint,
 *     which the raw base already matches, and this alias is merely unused. Gating it is not
 *     possible and would not be safe: the runner's environment carries no `DOCKER_NETWORK_MODE`
 *     (it takes no `env_file` by design, and the var is absent from its `environment:` block in
 *     every compose file), so the runner cannot tell "unset" from "bridge, but invisible to me" —
 *     and those two need OPPOSITE answers. A mode-gated alias would read "unset" and emit
 *     nothing on exactly the bridge deployments this exists to fix.
 *
 * What that last point leaves is a residual width: in host mode the allowlist also admits
 * `host.docker.internal` on the configured port, an endpoint the platform will not dispatch
 * there. It is not an attack surface. The endpoint is always platform-dispatched — the runner
 * reads it from the run request the agent service builds — and reaching the runner directly needs
 * `AGENTA_RUNNER_TOKEN` inside the compose network, where a forged request carries its own
 * credential anyway. The only real exposure is a third-party collector on the docker host at the
 * exact port of the configured Agenta api, which in practice is that api.
 */
function bridgeRewrittenBase(base: string): string | undefined {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return undefined;
  }
  if (!BRIDGE_REWRITTEN_HOSTS.has(url.hostname)) return undefined;
  url.hostname = "host.docker.internal";
  return url.toString().replace(/\/+$/, "");
}

/** The api bases `isAgentaIngest` accepts, in precedence order. Exported so a rejection can name
 * what it compared against — the failure is always a configuration gap, never a code path. */
export function configuredIngestBases(): string[] {
  const configured = [
    envApiUrl("AGENTA_API_INTERNAL_URL"),
    envApiUrl("AGENTA_API_URL"),
    CLOUD_API_BASE,
  ].filter((base): base is string => Boolean(base));

  return configured.flatMap((base) => {
    const bridged = bridgeRewrittenBase(base);
    return bridged ? [base, bridged] : [base];
  });
}

/**
 * Has the operator told this runner its platform's PUBLIC api base?
 *
 * Only `AGENTA_API_URL` counts. `AGENTA_API_INTERNAL_URL` is the in-network hop and never appears
 * in a dispatched run's trace endpoint, so it cannot settle whether a public-looking endpoint is
 * this platform or someone else's collector. Cloud is self-describing: a runner reaching the cloud
 * api needs no operator input, so the built-in cloud base counts as configured.
 */
export function publicApiBaseConfigured(): boolean {
  return Boolean(
    envApiUrl("AGENTA_API_URL") ||
    envApiUrl("AGENTA_API_INTERNAL_URL")?.startsWith(CLOUD_API_BASE),
  );
}

/**
 * Size budget of one OTLP request body. Agenta's ingest rejects a body above 10 MB with a 413 and
 * drops every span in it, so a trace is split into requests within this budget, with a margin
 * under the server limit. One span larger than the budget still goes out, alone (see
 * `chunkTraceBatch`).
 */
export const OTLP_MAX_REQUEST_BYTES = 5 * 1024 * 1024;

/** Protobuf size of one span sent alone. Summed per request, this overcounts the resource and
 * scope envelope that each extra span shares, so a request packed by it stays under its budget. */
function spanRequestBytes(span: ReadableSpan): number {
  try {
    return ProtobufTraceSerializer.serializeRequest([span])?.byteLength ?? 0;
  } catch {
    // Sizing is an estimate: a span the serializer rejects fails again, and is logged, at export.
    return 0;
  }
}

/**
 * Split spans into parent-first requests of at most `maxBytes` each. The one exception is a span
 * larger than `maxBytes`: it goes alone in its own request, so if the ingest rejects it, it does
 * not take its siblings down with it.
 */
export function chunkTraceBatch(
  spans: ReadableSpan[],
  maxBytes: number = OTLP_MAX_REQUEST_BYTES,
  sizeOf: (span: ReadableSpan) => number = spanRequestBytes,
): ReadableSpan[][] {
  const chunks: ReadableSpan[][] = [];
  let current: ReadableSpan[] = [];
  let currentBytes = 0;
  for (const span of orderParentFirst(spans)) {
    const bytes = sizeOf(span);
    if (current.length > 0 && currentBytes + bytes > maxBytes) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(span);
    currentBytes += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Buffer a trace's spans and export them when the trace completes. Two completion signals:
 *   - the root span ends (standalone run: invoke_agent IS the root), or
 *   - the run flushes explicitly by trace id (cross-boundary run: invoke_agent
 *     has a remote parent that never ends in this process, so root-end never fires).
 * A trace whose buffered spans reach `OTLP_MAX_REQUEST_BYTES` is also flushed early, and every
 * flush is split into requests within that size (one oversized span aside), so a long run no
 * longer sends one request the ingest rejects as too large. Agenta (v0.121.4 and later) recomputes a trace's cumulative
 * token/cost metrics from all its stored spans, so a trace sent in several requests keeps its
 * root aggregation.
 */
/** The runner's own tracers. The provider is registered globally, so any library that traces
 * through the OpenTelemetry API writes into it too: the Daytona SDK wraps each call in a span,
 * and the in-process engine polls a running command about once a second. Those spans belong to
 * no run, carry no credential, and are dropped here instead of reaching an export. */
const PI_TRACER = "agenta-pi-otel";
const SANDBOX_AGENT_TRACER = "agenta-sandbox-agent-otel";
const RUNNER_TRACERS = new Set([PI_TRACER, SANDBOX_AGENT_TRACER]);

class TraceBatchProcessor implements SpanProcessor {
  private readonly buffers = new Map<string, ReadableSpan[]>();
  /** traceId -> estimated protobuf bytes of the buffered spans (see `spanRequestBytes`). */
  private readonly bufferedBytes = new Map<string, number>();
  /** traceId -> the trace's last queued export. A trace's exports run one after another, so a
   * long run's early flushes never stack up concurrent requests, and its final flush resolves
   * only after every earlier one. */
  private readonly exportTails = new Map<string, Promise<void>>();

  constructor(private readonly maxRequestBytes: number) {}

  // Tag every span with the run id ambient in its start context (see `withRunId`), so a later
  // flush can tell which run produced it — concurrent runs sharing a trace id may have DIFFERENT
  // export targets, and a batch must go to the target of the run that produced it, not to
  // whichever run happens to still be registered on the trace.
  onStart(span: Span, parentContext: Context): void {
    const runId = runIdOf(parentContext);
    if (runId) spanRunIds.set(span.spanContext().spanId, runId);
  }

  onEnd(span: ReadableSpan): void {
    if (!RUNNER_TRACERS.has(span.instrumentationScope.name)) {
      spanRunIds.delete(span.spanContext().spanId);
      return;
    }
    const traceId = span.spanContext().traceId;
    const spanBytes = spanRequestBytes(span);
    // A trace that already fills a request is sent before this span would overflow it, so a
    // long run does not hold its whole trace until the end.
    if (
      (this.bufferedBytes.get(traceId) ?? 0) + spanBytes >
      this.maxRequestBytes
    ) {
      void this.flush(traceId);
    }
    const spans = this.buffers.get(traceId) ?? [];
    spans.push(span);
    this.buffers.set(traceId, spans);
    this.bufferedBytes.set(
      traceId,
      (this.bufferedBytes.get(traceId) ?? 0) + spanBytes,
    );
    // No parent in this process => this is the local root and the trace is done.
    if (!span.parentSpanContext?.spanId) {
      void this.flush(traceId);
    }
  }

  /** Export and drop one trace's buffered spans, split into one sub-batch PER RUN and shipped to
   * that run's own target (two runs sharing a trace id may have different endpoint/auth). Each
   * sub-batch is sent as parent-first requests of at most `maxRequestBytes`, one after another,
   * after every earlier export of this trace. Resolves once all of them return.
   * Does NOT clear the trace's registered redactors or per-run targets for runs other than the
   * ones this batch just exported — those live until each registered run releases (see
   * `releaseRunRedactor`/`releaseRunTarget`), since a later batch on the same trace id can still
   * be emitted by another still-running run sharing the trace. */
  flush(traceId: string): Promise<void> {
    const send = this.takeBuffered(traceId);
    const previous = this.exportTails.get(traceId);
    if (!send) return previous ?? Promise.resolve();
    // With nothing queued, start now: the export reads its credential at flush time.
    const tail = (previous ? previous.then(send) : send()).catch(() => {});
    this.exportTails.set(traceId, tail);
    void tail.then(() => {
      if (this.exportTails.get(traceId) === tail)
        this.exportTails.delete(traceId);
    });
    return tail;
  }

  /** Take one trace's buffered spans now, so spans that end later go to the next flush, and
   * return the function that sends them. Redaction and run grouping happen here, at take time. */
  private takeBuffered(traceId: string): (() => Promise<void>) | undefined {
    const spans = this.buffers.get(traceId);
    this.bufferedBytes.delete(traceId);
    if (!spans || spans.length === 0) return undefined;
    this.buffers.delete(traceId);

    // Redact at the sink: the last point before the spans leave the process. Apply every
    // redactor currently registered for this trace (concurrent runs sharing a trace id).
    const redactors = traceRedactors.get(traceId);
    if (redactors && redactors.size > 0)
      for (const span of spans) redactSpan(span, redactors);

    const byRun = traceTargets.get(traceId);
    const groups = new Map<string | undefined, ReadableSpan[]>();
    for (const span of spans) {
      const spanId = span.spanContext().spanId;
      const runId = spanRunIds.get(spanId);
      spanRunIds.delete(spanId);
      const group = groups.get(runId) ?? [];
      group.push(span);
      groups.set(runId, group);
    }

    const fallback = defaultTarget();
    const byTarget = new Map<ExportTarget, ReadableSpan[]>();
    for (const [runId, group] of groups.entries()) {
      const target = this.resolveRunTarget(byRun, runId, fallback);
      const list = byTarget.get(target) ?? [];
      list.push(...group);
      byTarget.set(target, list);
    }

    const sends = [...byTarget.entries()].map(([target, group]) => {
      return async () => {
        for (const chunk of chunkTraceBatch(group, this.maxRequestBytes))
          await this.exportChunk(traceId, target, chunk, redactors);
      };
    });
    return () => Promise.all(sends.map((send) => send())).then(() => undefined);
  }

  private resolveRunTarget(
    byRun: Map<string, ExportTarget> | undefined,
    runId: string | undefined,
    fallback: ExportTarget,
  ): ExportTarget {
    if (runId && byRun?.has(runId)) {
      return byRun.get(runId)!;
    }
    // A span tagged with a released or unknown run must not borrow another run's credential.
    if (runId) return fallback;
    // Attribute an untagged span to the active run target when the trace unambiguously
    // resolves to one destination/credential.
    if (byRun && byRun.size === 1) {
      return byRun.values().next().value!;
    }
    if (byRun && byRun.size > 1) {
      const targets = [...byRun.values()];
      const first = targets[0];
      const allMatch = targets.every((t) => {
        if (t.kind !== first.kind) return false;
        if (t.kind === "serialized") {
          return t.transport === (first as SerializedExportTarget).transport;
        }
        const httpFirst = first as HttpExportTarget;
        if (t.endpoint !== httpFirst.endpoint) return false;
        if (t.authorization === httpFirst.authorization) return true;
        try {
          return t.authorization() === httpFirst.authorization();
        } catch {
          return false;
        }
      });
      if (allMatch) return first;
    }
    return fallback;
  }

  /** Send one request of a trace to its run's target. Best effort: it never rejects. */
  private exportChunk(
    traceId: string,
    target: ExportTarget,
    spans: ReadableSpan[],
    redactors: Set<Redactor> | undefined,
  ): Promise<void> {
    if (target.kind === "serialized") {
      try {
        const body = serializeTraceBatch(spans);
        if (!body) throw new Error("OTLP trace serialization returned no body");
        return Promise.resolve(
          target.transport.export({
            body,
            traceId,
            spanCount: spans.length,
          }),
        ).catch((error) => {
          logSerializedTransportProblem(
            traceId,
            spans.length,
            error,
            redactors,
          );
        });
      } catch (error) {
        logSerializedTransportProblem(traceId, spans.length, error, redactors);
        return Promise.resolve();
      }
    }
    const ordered = orderParentFirst(spans);
    let resolvedTarget: ResolvedExportTarget;
    try {
      resolvedTarget = {
        endpoint: target.endpoint,
        authorization: target.authorization(),
      };
    } catch (error) {
      logExportProblem({
        traceId,
        endpoint: target.endpoint,
        authorization: undefined,
        spans: spans.length,
        redactors,
        outcome: "threw",
        error,
      });
      return Promise.resolve();
    }
    const problem = {
      traceId,
      endpoint: resolvedTarget.endpoint,
      authorization: resolvedTarget.authorization,
      spans: spans.length,
      redactors,
    };
    if (
      !resolvedTarget.authorization?.trim() &&
      isAgentaIngest(resolvedTarget.endpoint)
    ) {
      // Agenta's ingest rejects an unauthenticated export, so sending one buys nothing and
      // reports as a 401 that reads like a BAD credential. Say the credential is missing
      // instead, and drop the batch here.
      logExportProblem({ ...problem, outcome: "skipped" });
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let entry: ExporterCacheEntry | undefined;
      let exportSettled = false;
      const settleExport = (): void => {
        if (!exportSettled && entry) {
          exportSettled = true;
          completeExport(entry);
        }
        resolve();
      };
      try {
        entry = getExporter(resolvedTarget);
        entry.activeExports += 1;
        entry.exporter.export(ordered, (result) => {
          try {
            if (result.code === ExportResultCode.FAILED)
              logExportProblem({
                ...problem,
                outcome: "failed",
                error: result.error,
              });
          } finally {
            settleExport();
          }
        });
      } catch (err) {
        // A synchronous export throw (e.g. misconfigured exporter) must stay best-effort:
        // flush() is awaited without a catch, so a reject here would break the run.
        settleExport();
        logExportProblem({ ...problem, outcome: "threw", error: err });
      }
    });
  }

  forceFlush(): Promise<void> {
    const traceIds = new Set([
      ...this.buffers.keys(),
      ...this.exportTails.keys(),
    ]);
    return Promise.all(
      [...traceIds].map((traceId) => this.flush(traceId)),
    ).then(() => undefined);
  }

  shutdown(): Promise<void> {
    return this.forceFlush().then(async () => {
      await Promise.all(
        [...exporterCache.values(), ...retiringExporters].map((entry) =>
          shutdownExporter(entry),
        ),
      );
    });
  }
}

/**
 * The most attributes one span keeps. The SDK default is 128, and the SDK drops every attribute
 * set past the limit without a word. A chat span gets its input messages at request time and its
 * output, usage, finish reason, and cost at the end, so a long context used to push out exactly
 * the figures that matter. The input messages have their own, smaller budget
 * (`INPUT_MESSAGES_MAX_ATTRIBUTES`), which keeps this limit out of reach.
 */
const SPAN_ATTRIBUTE_COUNT_LIMIT = 1024;

let provider: NodeTracerProvider | undefined;
let processor: TraceBatchProcessor | undefined;

function ensureProvider(): void {
  if (provider) return;
  processor = new TraceBatchProcessor(OTLP_MAX_REQUEST_BYTES);
  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "pi-agent",
    }),
    spanLimits: { attributeCountLimit: SPAN_ATTRIBUTE_COUNT_LIMIT },
    spanProcessors: [processor],
  });
  provider.register();
}

/**
 * Flush one trace's spans to Agenta. Call after a run whose root has a remote parent. `redactor`
 * and `runId` are released from the trace's accumulators AFTER the export resolves — this run is
 * done contributing spans, but other runs still registered on the same trace id (a shared
 * distributed trace) keep their redactor/target live for later batches.
 */
export async function flushTrace(
  traceId?: string,
  redactor?: Redactor,
  runId?: string,
): Promise<void> {
  if (!processor || !traceId) return;
  try {
    await processor.flush(traceId);
  } finally {
    if (redactor) releaseRunRedactor(traceId, redactor);
    if (runId) releaseRunTarget(traceId, runId);
  }
}

/**
 * Order spans parent-before-child (preorder DFS) within one batch. Across a trace's batches a
 * child can leave before its parent, which is still running. Agenta's ingest does not need this
 * order: it builds each request's tree by parent id and recomputes a trace's totals from all its
 * stored spans.
 */
function orderParentFirst(spans: ReadableSpan[]): ReadableSpan[] {
  const byId = new Map(spans.map((s) => [s.spanContext().spanId, s]));
  const childrenOf = new Map<string, ReadableSpan[]>();
  const roots: ReadableSpan[] = [];
  for (const s of spans) {
    const parentId = s.parentSpanContext?.spanId;
    if (parentId && byId.has(parentId)) {
      const list = childrenOf.get(parentId) ?? [];
      list.push(s);
      childrenOf.set(parentId, list);
    } else {
      roots.push(s);
    }
  }
  const ordered: ReadableSpan[] = [];
  const visit = (s: ReadableSpan) => {
    ordered.push(s);
    for (const child of childrenOf.get(s.spanContext().spanId) ?? [])
      visit(child);
  };
  roots.forEach(visit);
  // Any spans not reached (defensive) get appended so nothing is dropped.
  if (ordered.length !== spans.length) {
    const seen = new Set(ordered);
    for (const s of spans) if (!seen.has(s)) ordered.push(s);
  }
  return ordered;
}

/** Serialize one complete trace batch in the exact parent-first order Agenta ingest expects. */
export function serializeTraceBatch(
  spans: ReadableSpan[],
): Uint8Array | undefined {
  return ProtobufTraceSerializer.serializeRequest(orderParentFirst(spans));
}

function logSerializedTransportProblem(
  traceId: string,
  spanCount: number,
  error: unknown,
  redactors?: Iterable<Redactor>,
): void {
  let message = error instanceof Error ? error.message : String(error);
  for (const redactor of redactors ?? [])
    message = redactor.redactString(message, "stderr") ?? message;
  console.error(
    "otel: serialized trace transport threw",
    JSON.stringify({ traceId, spans: spanCount, error: message.slice(0, 200) }),
  );
}

/** Build a parent Context from a W3C traceparent string, or undefined if absent/invalid. */
function parentContext(traceparent?: string): Context | undefined {
  if (!traceparent) return undefined;
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(
    traceparent.trim(),
  );
  if (!match) return undefined;
  const [, traceId, spanId, flags] = match;
  const spanContext: SpanContext = {
    traceId,
    spanId,
    // Honor the incoming sampled bit; default to sampled so child spans record.
    traceFlags:
      (parseInt(flags, 16) & 1) === 1 ? TraceFlags.SAMPLED : TraceFlags.NONE,
    isRemote: true,
  };
  return trace.setSpanContext(ROOT_CONTEXT, spanContext);
}

// ---------------------------------------------------------------------------
// Per-run config + content helpers
// ---------------------------------------------------------------------------

/** One run's tracing config. Mutated by the runner after the session is created. */
export interface RunConfig {
  /** False when this warm Pi turn did not receive a valid runner control file. */
  enabled?: boolean;
  /** OTLP traces endpoint for this run's trace (falls back to env). */
  endpoint?: string;
  /** Authorization header value for the OTLP export (falls back to env ApiKey). */
  authorization?: string;
  /** Optional bundle-safe Pi transport that receives raw OTLP bytes instead of sending HTTP. */
  serializedBatchTransport?: SerializedTraceBatchTransport;
  /** W3C traceparent from the caller; nests invoke_agent under that span. */
  traceparent?: string;
  /** W3C baggage from the caller (carried for future use). */
  baggage?: string;
  /** The session turn id, written as `ag.turn.id` on every span of the run. */
  sessionTurnId?: string;
  /** Drop prompt/completion/tool I/O from spans when false. */
  captureContent: boolean;
  /** Pi session id, set after createAgentSession so spans carry session.id. */
  sessionId?: string;
  /** Resolved provider, set after the model is picked. */
  provider?: string;
  /** Resolved model id, set after the model is picked. */
  requestModel?: string;
  /**
   * Skill names materialized for this run (author + forced `_agenta.*`), stamped on the agent
   * span so a trace shows which skills loaded (F-029). Set on the local-Pi path, where Pi's own
   * extension owns the agent span (the runner's sandbox-agent otel is span-less there).
   */
  skills?: string[];
  /** "name: reason" per skill that did NOT materialize; stamped beside `skills` (F-029). */
  skillsDropped?: string[];
  /** Per-run known-value redactor; scrubs the run's live secrets from exported spans. */
  redactor?: Redactor;
  /** True when a custom model connection serves this turn (see CUSTOM_CONNECTION). */
  customConnection?: boolean;
  /** The model the runner set on Pi, and whether it substituted (see MODEL_SELECTED). */
  selectedModel?: string;
  modelSubstituted?: boolean;
  /** Filled by the extension on agent_start so the runner can flush/return it. */
  traceId?: string;
}

/** A string output → ag.data.outputs (any type is valid there). */
function setOutput(span: Span, value: unknown, capture: boolean): void {
  if (!capture || value == null) return;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text.length > 0) span.setAttribute("output.value", text);
}

/**
 * ag.data.inputs must be a dict, so emit input.value as a JSON object string.
 * A non-object (raw string) would be relocated to ag.unsupported by Agenta.
 */
function setInputs(
  span: Span,
  obj: Record<string, unknown>,
  capture: boolean,
): void {
  if (!capture) return;
  span.setAttribute("input.value", JSON.stringify(obj));
  span.setAttribute("input.mime_type", "application/json");
}

function oiRole(role: string): string {
  return role === "toolResult" ? "tool" : role; // user | assistant | system | tool
}

function messageText(msg: any): string {
  const c = msg?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .filter((b: any) => b?.type === "text")
      .map((b: any) => b.text)
      .join("");
  }
  return "";
}

/**
 * Emit OpenInference structured messages so Agenta renders a proper message
 * thread. `llm.input_messages.*` -> ag.data.inputs.prompt.*,
 * `llm.output_messages.*` -> ag.data.outputs.completion.*.
 */
function emitMessages(
  span: Span,
  prefix: string,
  messages: any[],
  capture: boolean,
  budget?: AttributeBudget,
): void {
  if (!capture || !Array.isArray(messages)) return;
  messages.forEach((m, i) => {
    for (const [key, value] of messageAttributes(m, `${prefix}.${i}.message`)) {
      if (!budget) {
        span.setAttribute(key, value);
        continue;
      }
      // With a budget, every attribute spends from it and a value is clipped to what is left,
      // so no message, however large, can take the span past the budget.
      if (budget.attributes <= 0) return;
      const clipped = clipToBytes(value, budget.bytes);
      budget.attributes -= 1;
      budget.bytes -= Buffer.byteLength(clipped);
      span.setAttribute(key, clipped);
    }
  });
}

/** The OpenInference attributes of one message, in emission order. */
function* messageAttributes(m: any, base: string): Generator<[string, string]> {
  if (typeof m?.role === "string") yield [`${base}.role`, oiRole(m.role)];
  const text = messageText(m);
  if (text) yield [`${base}.content`, text];
  if (m?.role === "toolResult" && m.toolCallId)
    yield [`${base}.tool_call_id`, String(m.toolCallId)];
  if (!Array.isArray(m?.content)) return;
  const calls = m.content.filter((b: any) => b?.type === "toolCall");
  for (const [j, call] of calls.entries()) {
    const tc = `${base}.tool_calls.${j}.tool_call`;
    if (call.id) yield [`${tc}.id`, String(call.id)];
    if (typeof call.name === "string") yield [`${tc}.function.name`, call.name];
    yield [`${tc}.function.arguments`, JSON.stringify(call.arguments ?? {})];
  }
}

/**
 * Budget for the context copied onto a chat span as `llm.input_messages.*`. Every model call
 * carries the whole conversation so far, and a run's trace goes to Agenta in one OTLP request
 * with a size cap, so an unbounded copy grows with the square of the run length. The span keeps
 * the latest messages that fit the budget, oldest first. The newest message is always kept, cut
 * to the budget when it alone is larger.
 */
const INPUT_MESSAGES_MAX_ATTRIBUTES = 256;
const INPUT_MESSAGES_MAX_BYTES = 32_000;

interface AttributeBudget {
  attributes: number;
  bytes: number;
}

/** Cut `text` to at most `maxBytes` UTF-8 bytes, never inside a character. */
function clipToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  if (maxBytes <= 0) return "";
  const cut = Buffer.from(text).subarray(0, maxBytes).toString("utf8");
  return cut.endsWith("\uFFFD") ? cut.slice(0, -1) : cut;
}

/** The attributes and UTF-8 bytes `emitMessages` writes for one message. */
function messageFootprint(m: any): AttributeBudget {
  const footprint = { attributes: 0, bytes: 0 };
  for (const [, value] of messageAttributes(m, "")) {
    footprint.attributes += 1;
    footprint.bytes += Buffer.byteLength(value);
  }
  return footprint;
}

/** The latest messages that fit the input budget, in their original order (at least one). */
function latestMessagesWithinBudget(messages: any[]): any[] {
  let attributes = 0;
  let bytes = 0;
  let start = messages.length;
  while (start > 0) {
    const footprint = messageFootprint(messages[start - 1]);
    const fits =
      attributes + footprint.attributes <= INPUT_MESSAGES_MAX_ATTRIBUTES &&
      bytes + footprint.bytes <= INPUT_MESSAGES_MAX_BYTES;
    if (!fits && start < messages.length) break;
    attributes += footprint.attributes;
    bytes += footprint.bytes;
    start -= 1;
  }
  return messages.slice(start);
}

/** Emit a model call's input context within the input budget (see above). */
function emitInputMessages(
  span: Span,
  messages: any[],
  capture: boolean,
): void {
  if (!capture || !Array.isArray(messages)) return;
  emitMessages(
    span,
    "llm.input_messages",
    latestMessagesWithinBudget(messages),
    capture,
    {
      attributes: INPUT_MESSAGES_MAX_ATTRIBUTES,
      bytes: INPUT_MESSAGES_MAX_BYTES,
    },
  );
}

function toolResultText(result: any): string {
  if (!result) return "";
  if (typeof result === "string") return result;
  if (Array.isArray(result)) {
    return result
      .filter((c: any) => c?.type === "text")
      .map((c: any) => c.text)
      .join("");
  }
  if (result.content) return toolResultText(result.content);
  return JSON.stringify(result);
}

function lastAssistantText(messages: any): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant") return messageText(messages[i]);
  }
  return "";
}

/**
 * The TTL of a span's cache writes, which Anthropic bills at different rates. Claude Code writes
 * 1-hour entries, and claude-agent-acp reports only the total written, so the runner stamps "1h"
 * on a Claude chat span that wrote cache. Absent means the 5-minute TTL, the Anthropic default.
 */
const CACHE_WRITE_TTL = "agenta.usage.cache_write_ttl";

/**
 * Declares which token contract a span's `gen_ai.usage.input_tokens` follows.
 *
 * The runner writes `false`: its input count is EXCLUSIVE — uncached input only, with
 * `gen_ai.usage.cache_read.input_tokens` and `gen_ai.usage.cache_creation.input_tokens`
 * reported beside it rather than inside it. The OpenTelemetry GenAI contract means the
 * opposite (input already includes cached tokens), and pricing derives ordinary input by
 * subtracting the cache details from the count it is given. Agenta ingests OTLP from
 * third-party instrumentation as well as from this runner, so without this marker the two
 * contracts are indistinguishable and one of them is mispriced. An ABSENT marker means
 * inclusive, the OpenTelemetry meaning; every span this runner gives an input token count
 * carries the marker.
 */
const INPUT_TOKENS_INCLUDES_CACHE = "agenta.usage.input_tokens_includes_cache";

/**
 * Marks a model span whose model a custom model connection serves: the user's own gateway or
 * OpenAI-compatible deployment (see `servedByCustomConnection`). Such an endpoint
 * charges what it charges, so the bare model id on the span must not be priced at the public
 * provider rate. Set to `true` only on those spans; absent means a standard provider route.
 */
export const CUSTOM_CONNECTION = "agenta.model.custom_connection";

/**
 * The model id the runner set on the harness, in the harness's own spelling, and whether it is
 * another model than the run asked for (`modelSubstituted` in engines/sandbox_agent/model.ts).
 * `gen_ai.request.model` cannot say this: a Claude run that asked for a concrete id and ran its
 * tier alias reports only the alias.
 */
export const MODEL_SELECTED = "agenta.model.selected";
export const MODEL_SUBSTITUTED = "agenta.model.substituted";

function setModelSelection(
  span: Span,
  selected: string | undefined,
  substituted: boolean | undefined,
): void {
  if (selected) span.setAttribute(MODEL_SELECTED, selected);
  span.setAttribute(MODEL_SUBSTITUTED, substituted === true);
}

/** Fill an LLM span from a finished assistant message (model, tokens, finish, output). */
/** Returns the error message when the assistant turn failed (stopReason/errorMessage), else
 * undefined — so the caller can emit a matching `error` event, not just stamp the span. */
function applyAssistant(
  span: Span,
  msg: any,
  capture: boolean,
): string | undefined {
  if (msg.provider) span.setAttribute("gen_ai.system", msg.provider);
  if (msg.model) span.setAttribute("gen_ai.request.model", msg.model);
  if (msg.responseModel || msg.model)
    span.setAttribute("gen_ai.response.model", msg.responseModel ?? msg.model);
  if (msg.responseId) span.setAttribute("gen_ai.response.id", msg.responseId);
  if (msg.stopReason)
    span.setAttribute("gen_ai.response.finish_reasons", [
      String(msg.stopReason),
    ]);

  const u = msg.usage;
  if (u) {
    // Current GenAI names (mapped by Agenta's logfire adapter) ...
    span.setAttribute(INPUT_TOKENS_INCLUDES_CACHE, false);
    span.setAttribute("gen_ai.usage.input_tokens", u.input ?? 0);
    span.setAttribute("gen_ai.usage.output_tokens", u.output ?? 0);
    // ... and legacy names (mapped by Agenta's semconv.py). Emit both so token
    // usage is never silently dropped regardless of which adapter wins.
    span.setAttribute("gen_ai.usage.prompt_tokens", u.input ?? 0);
    span.setAttribute("gen_ai.usage.completion_tokens", u.output ?? 0);
    span.setAttribute(
      "gen_ai.usage.total_tokens",
      u.totalTokens ?? (u.input ?? 0) + (u.output ?? 0),
    );
    // Dotted form: matches logfire_adapter.py's ingest keys (underscore form was never read).
    // Nullish check, not truthy, so a real 0 is emitted like the other token fields.
    if (u.cacheRead != null)
      span.setAttribute("gen_ai.usage.cache_read.input_tokens", u.cacheRead);
    if (u.cacheWrite != null)
      span.setAttribute(
        "gen_ai.usage.cache_creation.input_tokens",
        u.cacheWrite,
      );
    if (u.cost?.total != null)
      span.setAttribute("gen_ai.usage.cost", u.cost.total);
    // The runner's pi-ai build patch (src/tools/pi-provider-cost-patch.ts) puts the provider's
    // billed charge (OpenRouter usage.cost) in cost.total and marks it. Name the source on the
    // span, so a reader can tell a billed charge from Pi's price-table estimate.
    if (typeof u.cost?.total === "number" && u.cost.source === "provider")
      span.setAttribute("agenta.usage.cost_source", "provider");
  }

  // Pi keeps transport details outside errorMessage. Preserve a bounded allowlist,
  // never provider payloads or headers, even when conversation capture is disabled.
  for (const diagnostic of (Array.isArray(msg.diagnostics)
    ? msg.diagnostics
    : []
  ).slice(-8)) {
    if (diagnostic?.type !== "provider_transport_failure") continue;
    const attributes: Record<string, string | number | boolean> = {};
    for (const [prefix, source, keys] of [
      ["error", diagnostic.error, ["name", "message", "code"]],
      [
        "transport",
        diagnostic.details,
        [
          "configuredTransport",
          "fallbackTransport",
          "eventsEmitted",
          "phase",
          "requestBytes",
        ],
      ],
    ] as const) {
      for (const key of keys) {
        const value = source?.[key];
        if (typeof value === "string")
          attributes[`${prefix}.${key}`] = value.slice(0, 2000);
        else if (
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value))
        )
          attributes[`${prefix}.${key}`] = value;
      }
    }
    span.addEvent("provider_transport_failure", attributes);
  }
  emitMessages(span, "llm.output_messages", [msg], capture);
  if (msg.stopReason === "error" || msg.errorMessage) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: msg.errorMessage });
    return String(msg.errorMessage || "agent run failed");
  }
  return undefined;
}

/**
 * Write the run's session id and session turn id on a span. Every span the runner makes carries
 * both, so ingest can fill the span's identity columns without walking to the root.
 */
function setRunIdentity(
  span: Span,
  sessionId: string | undefined,
  sessionTurnId: string | undefined,
): void {
  if (sessionId) span.setAttribute("ag.session.id", sessionId);
  if (sessionTurnId) span.setAttribute("ag.turn.id", sessionTurnId);
}

// ---------------------------------------------------------------------------
// Extension factory (one per run; state is closure-scoped)
// ---------------------------------------------------------------------------

export interface AgentaOtel {
  /** Register with DefaultResourceLoader.extensionFactories. */
  register: (pi: ExtensionAPI) => void;
  /** Mutable config; set sessionId/provider/requestModel after the session exists. */
  config: RunConfig;
  /** Replace all per-turn Pi state and reset usage before a warm prompt begins. */
  beginTurn: (next: Partial<RunConfig>) => void;
  /** Flush this run's trace to Agenta. Await before the process/response ends. */
  flush: () => Promise<void>;
  /** Run totals (tokens + cost) summed across turns, for roll-up onto the parent. */
  usage: () => AgentUsage;
}

/**
 * Build a tracing extension scoped to a single agent run. Pass `register` to the
 * resource loader, fill in `config.sessionId`/`provider`/`requestModel` once the
 * session and model are resolved, then `await flush()` after the prompt completes.
 */
export function createAgentaOtel(
  init: Partial<RunConfig> & { captureContent?: boolean },
): AgentaOtel {
  ensureProvider();

  const config: RunConfig = {
    enabled: init.enabled,
    endpoint: init.endpoint,
    authorization: init.authorization,
    serializedBatchTransport: init.serializedBatchTransport,
    traceparent: init.traceparent,
    baggage: init.baggage,
    captureContent: init.captureContent !== false,
    sessionId: init.sessionId,
    sessionTurnId: init.sessionTurnId,
    provider: init.provider,
    requestModel: init.requestModel,
    skills: init.skills,
    skillsDropped: init.skillsDropped,
    redactor: init.redactor,
    customConnection: init.customConnection,
    selectedModel: init.selectedModel,
    modelSubstituted: init.modelSubstituted,
  };

  const tracer = trace.getTracer(PI_TRACER, "0.1.0");
  const runId = mintRunId();

  function startRunSpan(name: string, parent: Context): Span {
    const span = tracer.startSpan(name, undefined, parent);
    setRunIdentity(span, config.sessionId, config.sessionTurnId);
    return span;
  }

  // Per-run span state — closure-scoped so concurrent runs never collide.
  let agentSpan: Span | undefined;
  let agentCtx: Context | undefined;
  let pendingPrompt: string | undefined;
  let currentTurn: { span: Span; ctx: Context; index?: number } | undefined;
  let llmSpan: Span | undefined;
  let lastContextMessages: any[] | undefined;
  let lastAgentMessages: any[] | undefined;
  const toolSpans = new Map<string, Span>();
  // Run totals, summed across every assistant turn. Stamped on the agent span and
  // returned so the caller can roll them up onto the workflow span in its own process
  // (the agent and workflow spans are exported in separate OTLP batches, and an Agenta
  // API before v0.121.4 rolls up each batch on its own, so it cannot bridge them).
  const runUsage = { input: 0, output: 0, total: 0, cost: 0 };
  // Whether ANY turn reported a cost. Without it a run the harness never priced is
  // indistinguishable from one it priced at zero, and the sum below would report the second.
  let costReported = false;

  // Whether Pi has no price for the model of the current call: a models.json model registered
  // without a cost table, which Pi fills with zeros (the built-in gateway model is one). Its
  // zero cost is not a measured price.
  let modelUnpriced = false;

  /**
   * On a custom connection Pi's cost is its public price-table estimate, not what the user's
   * endpoint charges, and for a model Pi has no price for it is a zero that measures nothing. In
   * both cases it leaves the span and the run usage, so the platform prices the tokens (or leaves
   * a custom connection unpriced). A provider-billed charge (the pi-ai cost patch marks it
   * `source: "provider"`) stays.
   */
  function withoutUnmeasuredCost(msg: any): any {
    const cost = msg?.usage?.cost;
    if (
      !(config.customConnection || modelUnpriced) ||
      !cost ||
      cost.source === "provider"
    ) {
      return msg;
    }
    const { cost: _estimate, ...usage } = msg.usage;
    return { ...msg, usage };
  }

  function accumulateUsage(msg: any): void {
    const u = msg?.usage;
    if (!u) return;
    const input = u.input ?? 0;
    const output = u.output ?? 0;
    runUsage.input += input;
    runUsage.output += output;
    runUsage.total += u.totalTokens ?? input + output;
    if (u.cost?.total != null) {
      runUsage.cost += u.cost.total;
      costReported = true;
    }
  }

  function beginTurn(next: Partial<RunConfig>): void {
    config.enabled = next.enabled;
    config.endpoint = next.endpoint;
    config.authorization = next.authorization;
    config.serializedBatchTransport = next.serializedBatchTransport;
    config.traceparent = next.traceparent;
    config.baggage = next.baggage;
    config.captureContent = next.captureContent !== false;
    config.sessionId = next.sessionId;
    config.sessionTurnId = next.sessionTurnId;
    config.provider = next.provider;
    config.requestModel = next.requestModel;
    config.skills = next.skills;
    config.skillsDropped = next.skillsDropped;
    config.redactor = next.redactor;
    config.customConnection = next.customConnection;
    config.selectedModel = next.selectedModel;
    config.modelSubstituted = next.modelSubstituted;
    config.traceId = undefined;
    lastAgentMessages = undefined;
    runUsage.input = 0;
    runUsage.output = 0;
    runUsage.total = 0;
    runUsage.cost = 0;
    costReported = false;
  }

  const register = (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", async (event: any) => {
      pendingPrompt = event?.prompt;
    });

    pi.on("agent_start", async () => {
      // Retries and compaction start another attempt within the same user turn.
      if (config.enabled === false || agentSpan) return;
      // Nest under the caller's workflow span when a traceparent was supplied,
      // so the whole run joins the /invoke trace; otherwise start a fresh root.
      // Tag the run id onto the start context BEFORE creating the root span, so onStart
      // attributes invoke_agent itself (and every descendant) to this run.
      const parent = withRunId(
        parentContext(config.traceparent) ?? context.active(),
        runId,
      );
      agentSpan = startRunSpan("invoke_agent", parent);
      agentSpan.setAttribute("openinference.span.kind", "AGENT");
      agentSpan.setAttribute("gen_ai.operation.name", "invoke_agent");
      agentSpan.setAttribute("gen_ai.agent.name", "pi");
      // F-029/F-036: record which skills loaded on Pi's own agent span under the recognized
      // `ag.meta.*` namespace, so a local-Pi trace shows the surfaced skills (not just the author
      // config echoed elsewhere) AND Agenta's OTel ingest keeps them in a first-class `ag.*` bucket
      // rather than relocating an unrecognized `ag.agent.*` key to `ag.unsupported.*`. The set is
      // passed from the runner through the per-turn trace control.
      if (config.skills && config.skills.length > 0) {
        agentSpan.setAttribute("ag.meta.skills.loaded", config.skills);
        agentSpan.setAttribute("ag.meta.skills.count", config.skills.length);
      }
      if (config.skillsDropped && config.skillsDropped.length > 0) {
        agentSpan.setAttribute("ag.meta.skills.dropped", config.skillsDropped);
      }
      if (config.sessionId) {
        agentSpan.setAttribute("session.id", config.sessionId);
        agentSpan.setAttribute("gen_ai.conversation.id", config.sessionId);
      }
      setInputs(
        agentSpan,
        { prompt: pendingPrompt ?? "" },
        config.captureContent,
      );

      const traceId = agentSpan.spanContext().traceId;
      config.traceId = traceId;
      registerRunTarget(
        traceId,
        runId,
        config.serializedBatchTransport
          ? {
              kind: "serialized",
              transport: config.serializedBatchTransport,
            }
          : {
              kind: "http",
              endpoint: config.endpoint ?? defaultTarget().endpoint,
              authorization: () =>
                config.authorization ?? defaultTarget().authorization(),
            },
      );
      if (config.redactor) registerRunRedactor(traceId, config.redactor);
      agentCtx = trace.setSpan(parent, agentSpan);
    });

    // The messages handed to the next LLM call — the chat span's input.
    pi.on("context", async (event: any) => {
      if (Array.isArray(event?.messages)) lastContextMessages = event.messages;
    });

    pi.on("turn_start", async (event: any) => {
      if (config.enabled === false) return;
      const parent = agentCtx ?? context.active();
      const name =
        event?.turnIndex != null ? `turn ${event.turnIndex}` : "turn";
      const span = startRunSpan(name, parent);
      span.setAttribute("openinference.span.kind", "CHAIN");
      if (event?.turnIndex != null)
        span.setAttribute("pi.turn.index", event.turnIndex);
      currentTurn = {
        span,
        ctx: trace.setSpan(parent, span),
        index: event?.turnIndex,
      };
    });

    pi.on("before_provider_request", async (_event: any, ctx: any) => {
      if (config.enabled === false) return;
      const parent = currentTurn?.ctx ?? agentCtx ?? context.active();
      const modelId = config.requestModel ?? ctx?.model?.id;
      const providerName = config.provider ?? ctx?.model?.provider;
      modelUnpriced = hasZeroPriceTable(ctx?.model);
      llmSpan = startRunSpan(modelId ? `chat ${modelId}` : "chat", parent);
      llmSpan.setAttribute("openinference.span.kind", "LLM");
      llmSpan.setAttribute("gen_ai.operation.name", "chat");
      if (providerName) llmSpan.setAttribute("gen_ai.system", providerName);
      if (modelId) llmSpan.setAttribute("gen_ai.request.model", modelId);
      if (config.customConnection)
        llmSpan.setAttribute(CUSTOM_CONNECTION, true);
      setModelSelection(llmSpan, config.selectedModel, config.modelSubstituted);
      if (lastContextMessages)
        emitInputMessages(llmSpan, lastContextMessages, config.captureContent);
    });

    pi.on("message_end", async (event: any) => {
      const msg = withoutUnmeasuredCost(event?.message);
      if (!msg || msg.role !== "assistant") return;
      accumulateUsage(msg);
      if (!llmSpan) return;
      applyAssistant(llmSpan, msg, config.captureContent);
      llmSpan.end();
      llmSpan = undefined;
    });

    pi.on("tool_execution_start", async (event: any) => {
      if (config.enabled === false) return;
      const parent = currentTurn?.ctx ?? agentCtx ?? context.active();
      const name = event?.toolName
        ? `execute_tool ${event.toolName}`
        : "execute_tool";
      const span = startRunSpan(name, parent);
      span.setAttribute("openinference.span.kind", "TOOL");
      span.setAttribute("gen_ai.operation.name", "execute_tool");
      if (event?.toolName)
        span.setAttribute("gen_ai.tool.name", event.toolName);
      if (event?.toolCallId)
        span.setAttribute("gen_ai.tool.call.id", event.toolCallId);
      setInputs(
        span,
        (event?.args as Record<string, unknown>) ?? {},
        config.captureContent,
      );
      if (event?.toolCallId) toolSpans.set(event.toolCallId, span);
    });

    pi.on("tool_execution_end", async (event: any) => {
      const span = event?.toolCallId
        ? toolSpans.get(event.toolCallId)
        : undefined;
      if (!span) return;
      setOutput(span, toolResultText(event?.result), config.captureContent);
      if (event?.isError) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
      toolSpans.delete(event.toolCallId);
    });

    pi.on("turn_end", async (event: any) => {
      // Safety net: if the LLM span is still open (no assistant message_end seen),
      // close it from the turn's assistant message.
      if (llmSpan && event?.message) {
        const msg = withoutUnmeasuredCost(event.message);
        applyAssistant(llmSpan, msg, config.captureContent);
        accumulateUsage(msg);
        llmSpan.end();
        llmSpan = undefined;
      }
      if (currentTurn) {
        currentTurn.span.end();
        currentTurn = undefined;
      }
    });

    pi.on("agent_end", async (event: any) => {
      lastAgentMessages = event?.messages;
    });

    pi.on("agent_settled", async () => {
      if (!agentSpan) return;
      // Cancellation may skip message_end, tool_execution_end, and turn_end. Close every child
      // before the agent root so the one native batch contains all partial work Pi still holds.
      if (llmSpan) {
        llmSpan.end();
        llmSpan = undefined;
      }
      for (const span of toolSpans.values()) span.end();
      toolSpans.clear();
      if (currentTurn) {
        currentTurn.span.end();
        currentTurn = undefined;
      }
      setOutput(
        agentSpan,
        lastAssistantText(lastAgentMessages),
        config.captureContent,
      );
      const finalAssistant = lastAgentMessages?.findLast(
        (message: any) => message?.role === "assistant",
      );
      if (finalAssistant?.stopReason === "error") {
        agentSpan.setStatus({
          code: SpanStatusCode.ERROR,
          message: finalAssistant.errorMessage,
        });
      }
      // Each `chat` span owns its own tokens and cost. Ingest reads `gen_ai.usage.*` as the
      // span's incremental value and rolls children up into the parent, so repeating the run
      // total here would count it twice.
      agentSpan.end();
      agentSpan = undefined;
      agentCtx = undefined;
      lastContextMessages = undefined;
    });
  };

  return {
    register,
    config,
    beginTurn,
    flush: () => flushTrace(config.traceId, config.redactor, runId),
    // The usage writeback (`extensions/agenta.ts`) serializes this straight onto the wire, so
    // an unreported cost has to leave the key off rather than ship the running sum's 0.
    usage: () => (costReported ? { ...runUsage } : stripCost(runUsage)),
  };
}

/** Whether a Pi model carries a cost table whose every rate is zero (Pi's default for a model
 * registered without one). A model with no table at all is not judged. */
function hasZeroPriceTable(model: any): boolean {
  const cost = model?.cost;
  if (!cost || typeof cost !== "object") return false;
  return ["input", "output", "cacheRead", "cacheWrite"].every(
    (rate) => cost[rate] == null || cost[rate] === 0,
  );
}

/** Drop the cost key, so an unpriced run reads as unknown rather than measured-free. */
function stripCost(usage: {
  input: number;
  output: number;
  total: number;
}): AgentUsage {
  return { input: usage.input, output: usage.output, total: usage.total };
}

// ---------------------------------------------------------------------------
// sandbox-agent / ACP tracer (one per run; state is closure-scoped)
// ---------------------------------------------------------------------------
//
// The Pi extension above hooks Pi's in-process `pi.on(...)` events. Under sandbox-agent the
// harness runs as a separate process and we never see those events; instead the sandbox-agent
// SDK surfaces the run as ACP `session/update` notifications (agent_message_chunk,
// tool_call, tool_call_update, usage_update). This tracer builds the SAME span tree
// from that event stream, so tracing is uniform across every harness sandbox-agent drives
// (Pi, Claude Code, ...) and always nests under the caller's `/invoke` span.
//
// Span tree (per prompt turn):
//   invoke_agent          (AGENT)
//     turn 0              (CHAIN)
//       chat <model>      (LLM)   — model interaction; usage where the harness reports it
//       execute_tool <n>  (TOOL)  — one per ACP tool_call

/** Text of an ACP ContentBlock (the shape carried by message/thought chunks). */
function acpBlockText(block: any): string {
  if (!block) return "";
  if (typeof block === "string") return block;
  if (block.type === "text" && typeof block.text === "string")
    return block.text;
  return "";
}

/** Serialized form of real tool args, for change detection; undefined when absent/`{}`. */
function toolInputJson(input: unknown): string | undefined {
  if (!hasToolArgs(input)) return undefined;
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

/**
 * Whether a tool's `rawInput` holds real, inspectable args. A harness can announce a call with
 * an absent or empty `{}` input and fill the args in on a later `tool_call_update` (Pi does);
 * both placeholders count as "no args yet" so we know to refresh the tool_call once the real
 * args land. Purely shape-based — no harness-specific logic.
 */
function hasToolArgs(input: unknown): boolean {
  if (input == null) return false;
  if (
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input as Record<string, unknown>).length === 0
  )
    return false;
  return true;
}

/** Text of an ACP tool_call `content` array (ToolCallContent[]). */
function acpToolContentText(content: any): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => acpBlockText(c?.content ?? c))
      .filter(Boolean)
      .join("");
  }
  return "";
}

/** JSON of a value, treating "no information" serializations as absent. */
function jsonText(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    if (!text || text === "{}" || text === "[]" || text === "null") return "";
    return text;
  } catch {
    return "";
  }
}

/**
 * Text of an OBJECT `rawOutput`. codex-acp sends no `content` array on the update that
 * completes most tool calls — it sends a plain object whose shape depends on the tool: shell/exec
 * `{formatted_output, exit_code}`, an MCP call `{result, error}` (result being an MCP
 * CallToolResult carrying `content[]`), the unified exec path `{output}`. `acpToolContentText`
 * reads none of those and returns "", which is why every codex tool result — successes and
 * failures alike — stored and streamed empty.
 *
 * Candidates are tried in that order and an empty one falls through to the next, so a failed MCP
 * call (`{result: null, error: "..."}`) carries its real error message; an object with no known
 * key serializes whole, so a completed call is never silently empty.
 */
function acpRawOutputText(raw: any): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  for (const key of ["formatted_output", "result", "output", "error"]) {
    const value = raw[key];
    if (typeof value === "string") {
      if (value) return value;
      continue;
    }
    if (value && typeof value === "object") {
      const text =
        acpToolContentText(value.content) || acpToolContentText(value);
      if (text) return text;
      const json = jsonText(value);
      if (json) return json;
    }
  }
  return jsonText(raw);
}

/**
 * A piece of a running command's output. codex-acp streams the output here, and the update
 * that completes the call repeats it only when a piece is missing.
 */
function acpStreamedOutput(update: any): string {
  const data = update?._meta?.terminal_output_delta?.data;
  return typeof data === "string" ? data : "";
}

/** The exit code of a finished command, so a command that printed nothing is not silently empty. */
function acpExitCodeText(update: any): string {
  const code = update?._meta?.terminal_exit?.exit_code;
  return typeof code === "number" ? JSON.stringify({ exit_code: code }) : "";
}

/**
 * Is this line part of the pi-acp startup banner that some setups emit as the first agent
 * message chunk, ahead of the real answer? pi-acp's `buildStartupInfo` produces, in order:
 *
 *   pi v0.79.4
 *   ---
 *   (blank)
 *   ## Context
 *   - /tmp/agenta-sandbox-agent-XXXX/AGENTS.md
 *   (blank)
 *   ## Skills            (when skills are installed)
 *   - /path/to/skill.md
 *   (blank)
 *   New version available: v0.80.2 (installed v0.79.4). Run: `npm i -g @earendil-works/pi-coding-agent`
 *
 * The markdown markers (`## `, `- `) are stripped when the playground renders the text, so the
 * user sees a bare `Context` heading and an unprefixed absolute `.../AGENTS.md` path — but the
 * raw chunk still carries the markdown, so we match BOTH the raw and the rendered shapes. The
 * "New version available" notice is emitted even when `quietStartup` suppresses the rest, so it
 * must be matched on its own. We only ever strip a LEADING run of these lines, so a genuine
 * answer that happens to contain such words later is never touched.
 */
export function isBannerLine(line: string): boolean {
  const t = line.trim();
  return (
    t === "" ||
    t === "---" ||
    /^pi v\d+\.\d+\.\d+\b/.test(t) ||
    // section heading, raw ("## Context") or rendered ("Context"); same for "Skills"
    /^(?:#{1,6}\s*)?(?:Context|Skills|Extensions)\s*$/.test(t) ||
    // an AGENTS.md / *.md path item, list-prefixed ("- /…/AGENTS.md") or bare ("/…/AGENTS.md")
    /^(?:-\s+)?\/\S*\.(?:md|js)\s*$/.test(t) ||
    // upgrade notice: "New version available: vX (installed vY). Run: `npm i -g …`"
    /^New version available:/.test(t) ||
    /^Run:\s*`?npm\s+i\b/.test(t)
  );
}

/**
 * Strip a leading run of pi-acp startup-banner lines from `text`. Returns the text past the
 * banner (trimmed) when at least one non-blank banner line was seen, otherwise the original.
 */
export function stripStartupBanner(text: string): string {
  const lines = text.split("\n");
  let i = 0;
  let sawBanner = false;
  while (i < lines.length && isBannerLine(lines[i])) {
    if (lines[i].trim() !== "") sawBanner = true;
    i++;
  }
  return sawBanner ? lines.slice(i).join("\n").trim() : text;
}

/**
 * Streaming-safe variant. Given the cumulative assistant text so far, return the portion that
 * is safe to surface as a delta now, plus whether the leading banner region is fully resolved.
 *
 * The banner always arrives at the START of the stream and may straddle chunk boundaries, so we
 * must not classify the LAST line until we know it is complete (a trailing newline, or a later
 * chunk, settles it). While the text seen so far is entirely banner-or-blank we return
 * `{ body: "", settled: false }` and the caller holds emission; once a non-banner line appears
 * we return everything from it onward and never re-buffer again. `start` is the byte offset of
 * the body within `text` (after leading whitespace), so the caller can slice later chunks from
 * the same offset — the banner is a stable leading prefix of the cumulative stream.
 */
export function splitLeadingBanner(text: string): {
  body: string;
  settled: boolean;
  start: number;
} {
  const endsWithNewline = text.endsWith("\n");
  const lines = text.split("\n");
  // The final element is a partial line unless the text ended on a newline.
  const lastIsPartial = !endsWithNewline;
  let i = 0;
  let offset = 0; // byte offset of line i within `text`
  let sawBanner = false;
  while (i < lines.length) {
    const isLast = i === lines.length - 1;
    if (isLast && lastIsPartial && sawBanner) {
      // We are at the banner boundary with a still-arriving partial line. It could complete into
      // either another banner line or the first line of the real answer — only a later chunk (or
      // a newline) settles it, so hold. (When no banner has been seen, there is nothing to
      // suppress: settle on the partial line and stream it without latency.)
      return { body: "", settled: false, start: -1 };
    }
    if (!isBannerLine(lines[i])) break;
    sawBanner = true;
    offset += lines[i].length + 1; // +1 for the consumed "\n"
    i++;
  }
  if (i >= lines.length) {
    // Consumed every (complete) line as banner — nothing real has started yet.
    return { body: "", settled: false, start: -1 };
  }
  const rest = text.slice(offset);
  // Drop the blank line(s) that separate the banner from the answer, but never trim a
  // banner-free stream — a genuine answer may legitimately begin with whitespace.
  const ws = sawBanner ? rest.length - rest.replace(/^\s+/, "").length : 0;
  return { body: rest.slice(ws), settled: true, start: offset + ws };
}

/** Split a resolved model id ("openai-codex/gpt-5.5") into provider + id. */
function splitModel(model?: string): { provider?: string; id?: string } {
  if (!model) return {};
  const slash = model.indexOf("/");
  if (slash === -1) return { id: model };
  return { provider: model.slice(0, slash), id: model.slice(slash + 1) };
}

export interface SandboxAgentOtelInit extends Omit<
  Partial<RunConfig>,
  "authorization" | "serializedBatchTransport"
> {
  /**
   * Authorization for the OTLP exporter. The runner supplies a provider so a long-lived turn
   * uses the latest session credential when it exports. A string remains accepted for local
   * callers and focused tests.
   */
  authorization?: string | AuthorizationProvider;
  captureContent?: boolean;
  /** Harness id ("pi" / "claude"); becomes gen_ai.agent.name. */
  harness?: string;
  /** Resolved model id ("openai-codex/gpt-5.5"); set on the LLM span. */
  model?: string;
  /** True when `model` is another model than the run asked for (see MODEL_SUBSTITUTED). */
  modelSubstituted?: boolean;
  /**
   * True when the user's own model connection serves the run (`servedByCustomConnection`), so
   * the model spans say so (see CUSTOM_CONNECTION).
   */
  customConnection?: boolean;
  /**
   * Skill names actually materialized for this run — BOTH the author-supplied skills and the
   * forced Agenta platform `_agenta.*` skills the server injected. Stamped on the agent span so
   * a trace shows which skills loaded (F-029), not just the author config echoed elsewhere.
   */
  skills?: string[];
  /** "name: reason" per skill that did NOT materialize; stamped beside `skills`. */
  skillsDropped?: string[];
  /**
   * Emit the span tree from the ACP event stream. Default true. Set false when the
   * harness instruments itself (e.g. Pi via the agenta extension propagates the trace
   * context and emits its own real turn/chat/tool spans) — then this only accumulates
   * the reply text and builds no spans, so the two do not double up.
   */
  emitSpans?: boolean;
  /**
   * Live event sink. When set, each `AgentEvent` is flushed here the moment it is built
   * (in addition to being recorded in `events[]`), and the text/reasoning blocks are
   * emitted as `*_start`/`*_delta`/`*_end` lifecycle events rather than coalesced at the
   * end. When unset (the one-shot path), only the coalesced `message`/`thought` land in
   * `events[]`. This split is what keeps a delta'd block from being re-sent in full.
   */
  emit?: EmitEvent;
  /**
   * Called for every sign of progress the turn shows, with or without `emit`: each event the run
   * records, plus, on the one-shot path where text and reasoning are coalesced instead of
   * recorded, each text chunk past the startup banner and each reasoning chunk. The run limits
   * read it, so a non-streaming turn that is answering never looks stalled.
   */
  onProgress?: () => void;
  /** Stop the turn through the engine's existing run-limit cancellation path. */
  onOutputLimit?: (reason: string) => void;
}

export interface SandboxAgentOtel {
  /** Start the invoke_agent (AGENT) span as a child of the caller's traceparent. */
  start(input: { prompt?: string; messages?: any[]; sessionId?: string }): void;
  /** Feed one ACP `session/update` payload (the `update` object). */
  handleUpdate(update: any, admitted?: boolean): void;
  /** Admit a raw update before the engine retains correlation, timer or pause state. */
  admitUpdate(update: any): boolean;
  /**
   * Record an event the ACP stream does not carry (e.g. an `interaction_request` raised via
   * the permission callback). Routes through the same choke point as stream events, so it
   * lands in both the live sink and the batch `events()` log in build order.
   */
  emitEvent(event: AgentEvent): void;
  /** End all open spans. Returns the accumulated assistant text. `stopReason` (e.g. "paused")
   *  is stamped on the terminal `done` record so hydration can distinguish a pause from a boundary. */
  finish(stopReason?: string): string;
  /**
   * Record a run-level error on the agent span: the user-facing message (F-030) plus the
   * provider that failed, and an OTel exception event, so a trace carries the same diagnostic
   * the HTTP response does (it previously showed only an error COUNT). Call before finish/flush.
   */
  recordError(message: string, provider?: string): void;
  /** Set final run usage before finish/flush so events and exported spans carry final totals. */
  setUsage(usage: AgentUsage | undefined): void;
  /** The turn's token counts (with cache reads and writes) for the model span. Not on the wire. */
  setTokenDetail(tokens: ModelTokenUsage | undefined): void;
  /** Flush this run's trace to Agenta (invoke_agent has a remote parent). */
  flush(): Promise<void>;
  /** Trace id of the run (the caller's trace when a traceparent was passed). */
  traceId(): string | undefined;
  /** Accumulated assistant output text so far. */
  output(): string;
  /** The structured event log built from the ACP stream (tool calls, usage, final message). */
  events(): AgentEvent[];
  /** Settle open tool calls except those intentionally left pending. */
  settleOpenToolCalls(
    isExcluded: (id: string) => boolean,
    message: string,
  ): void;
  /** Snapshot the ids whose tool calls have no terminal result yet. */
  openToolCallIds(): string[];
  /** Whether `settleOpenToolCalls` already closed this tool-call id. */
  wasForceSettled(toolCallId: string): boolean;
  /**
   * Mark a tool-call id as DENIED (the runner replied `reject` to its gate). Its closing failed
   * result then carries `denied: true` so the egress projects `tool-output-denied` (a decline)
   * rather than `tool-output-error` (a breakage). No-op for a falsy id.
   */
  markToolCallDenied(toolCallId: string | undefined): void;
  /** Run token/cost totals from the stream, when the harness reported `usage_update`. */
  usage(): AgentUsage | undefined;
}

/**
 * Build an ACP-event-driven tracer scoped to a single sandbox-agent run. Call `start` once,
 * `handleUpdate` for every ACP session update, then `finish` + `await flush`.
 */
export function createSandboxAgentOtel(
  init: SandboxAgentOtelInit,
): SandboxAgentOtel {
  ensureProvider();

  const capture = init.captureContent !== false;
  const emitSpans = init.emitSpans !== false;
  const endpoint = init.endpoint ?? defaultTarget().endpoint;
  // A run whose request carries no authorization header resolves to an empty value, not to
  // undefined. The shared provider keeps runner and Pi export behavior identical.
  const authorization = platformAuthorizationProvider(init.authorization);
  const { provider, id: modelId } = splitModel(init.model);
  const customConnection = init.customConnection === true;
  const tracer = trace.getTracer(SANDBOX_AGENT_TRACER, "0.1.0");
  const runId = mintRunId();
  const streamTrace = createStreamTrace({ harness: init.harness });
  // The session every span carries; `start` may name the session the run resolved.
  let sessionId = init.sessionId;

  function startRunSpan(name: string, parent: Context): Span {
    const span = tracer.startSpan(name, undefined, parent);
    setRunIdentity(span, sessionId, init.sessionTurnId);
    return span;
  }

  let agentSpan: Span | undefined;
  let agentCtx: Context | undefined;
  let turnSpan: Span | undefined;
  let turnCtx: Context | undefined;
  let llmSpan: Span | undefined;
  let runTraceId: string | undefined;
  let standaloneErrorRecorded = false;
  let accumulated = "";
  let reasoningAccumulated = "";
  let usage: AgentUsage | undefined;
  // Set once the engine hands over the turn's final usage; a later stream reading must not replace it.
  let usageSettled = false;
  let tokenDetail: ModelTokenUsage | undefined;
  const events: AgentEvent[] = [];
  const outputBudget = createOutputBudget(init.onOutputLimit);
  let finished = false;
  const admitUpdate = (update: any): boolean =>
    !finished && outputBudget.accept(update);
  // `inputJson` is the serialized form of the last-RECORDED input for the call, so a later
  // `tool_call_update` can refresh the recorded args whenever they genuinely change.
  const toolSpans = new Map<
    string,
    { span?: Span; name: string; inputJson?: string; streamedOutput?: string }
  >();
  // Tool-call ids the runner replied `reject` to for a HITL deny. The harness closes such a call
  // as a FAILED tool call (`isError`), indistinguishable on the wire from a real breakage, so the
  // deny mapping records the id here and `maybeCloseTool` stamps the closing result `denied`.
  const deniedToolCallIds = new Set<string>();

  // Live emission. `record` is the single choke point for every event: it appends to the
  // result log and, on the streaming path, flushes the event the moment it is built — so
  // the live order is byte-identical to `events[]`. A sink failure never aborts the run.
  const sink = init.emit;
  const onProgress = init.onProgress ?? (() => {});
  function record(event: AgentEvent): void {
    events.push(event);
    onProgress();
    if (sink) {
      try {
        sink(event);
      } catch {
        // a downstream sink error must not break the agent run
      }
    }
  }

  /**
   * Stamp token counts on a LEAF model span, the one span that owns them. Input is exclusive of
   * cache (see INPUT_TOKENS_INCLUDES_CACHE); cache reads and writes ride beside it.
   */
  function stampTokens(span: Span, t: ModelTokenUsage): void {
    const total = t.input + t.output + t.cacheRead + t.cacheWrite;
    // All zeros is the absence of a measurement, not a measured zero.
    if (total <= 0) return;
    span.setAttribute(INPUT_TOKENS_INCLUDES_CACHE, false);
    span.setAttribute("gen_ai.usage.input_tokens", t.input);
    span.setAttribute("gen_ai.usage.output_tokens", t.output);
    span.setAttribute("gen_ai.usage.prompt_tokens", t.input);
    span.setAttribute("gen_ai.usage.completion_tokens", t.output);
    span.setAttribute("gen_ai.usage.total_tokens", total);
    span.setAttribute("gen_ai.usage.cache_read.input_tokens", t.cacheRead);
    span.setAttribute("gen_ai.usage.cache_creation.input_tokens", t.cacheWrite);
  }

  /**
   * Stamp the turn's usage on its chat span: the tokens of every model call in the turn, summed,
   * and the harness cost when it reported one (Claude's turn share). The span stands for many
   * calls, so without a cost the platform prices the sum as one request. Codex reports neither a
   * cost nor per-call counts, so a Codex turn whose calls together cross a long-context price tier
   * is priced at that tier: a known limit.
   */
  function stampModelUsage(span: Span): void {
    const tokens =
      tokenDetail ??
      (usage
        ? {
            input: usage.input,
            output: usage.output,
            cacheRead: 0,
            cacheWrite: 0,
          }
        : undefined);
    if (tokens) stampTokens(span, tokens);
    if (init.harness === "claude" && tokens && tokens.cacheWrite > 0)
      span.setAttribute(CACHE_WRITE_TTL, "1h");
    if (usage?.cost != null) span.setAttribute("gen_ai.usage.cost", usage.cost);
  }

  function setTokenDetail(tokens: ModelTokenUsage | undefined): void {
    tokenDetail = tokens;
  }

  /**
   * Set the run's final usage. With token detail set (call `setTokenDetail` first), the usage
   * reports the counts the model span carries: every model call of the turn, and cache reads and
   * writes in the total. A harness that traces its own spans (Pi) keeps the usage it reported.
   */
  function setUsage(finalUsage: AgentUsage | undefined): void {
    usageSettled = true;
    const t = emitSpans ? tokenDetail : undefined;
    let merged: AgentUsage | undefined = t
      ? {
          ...finalUsage,
          input: t.input,
          output: t.output,
          total: t.input + t.output + t.cacheRead + t.cacheWrite,
        }
      : finalUsage;
    // Claude's cost is its public price-table estimate, not what a custom connection charges. A
    // self-tracing harness (Pi) already left its estimate out and keeps a provider-billed charge.
    if (merged && customConnection && emitSpans) {
      const { cost: _estimate, ...tokens } = merged;
      merged = tokens;
    }
    if (!merged) return;
    usage = merged;
    const event: AgentEvent = { type: "usage", ...merged };
    if (!sink) {
      const index = events.findLastIndex((e) => e.type === "usage");
      if (index !== -1) {
        events[index] = event;
        return;
      }
    }
    record(event);
  }

  // Text/reasoning block lifecycle (streaming path only). At most one block of each kind is
  // open; each gets a stable, monotonic id. `*Emitted` tracks the total text delivered as
  // deltas across the whole run (NOT per block) — `accumulated` is run-long, so the next
  // delta is always its remainder. Block boundaries (a tool call between two text runs) only
  // insert start/end markers; they must not reset the counter, or the second block would
  // re-emit the first block's text.
  let textBlockId: string | undefined;
  let textEmitted = "";
  let anyTextDelta = false;
  // Streaming banner suppression: pi-acp emits its startup banner as the FIRST agent message
  // chunk, ahead of the real answer. The one-shot `finish()` path strips it from the coalesced
  // text, but the streaming path flushes deltas as they arrive, before finish() ever runs — so
  // the banner would leak to the client. We hold the leading deltas until the banner region is
  // resolved (it may straddle chunk boundaries), then stream only the body past it. Once a real
  // line has started, `bannerSettled` latches true and we never strip again.
  let bannerSettled = false;
  // Once the banner region resolves, the real answer begins at this byte offset in `accumulated`;
  // every later chunk is streamed as `accumulated.slice(bannerEnd)` so the banner never reappears.
  let bannerEnd = 0;
  let reasoningBlockId: string | undefined;
  let reasoningEmitted = "";
  let blockSeq = 0;
  const nextId = (prefix: string): string => `${prefix}-${blockSeq++}`;

  function closeText(): void {
    if (textBlockId === undefined) return;
    record({ type: "message_end", id: textBlockId });
    textBlockId = undefined;
    streamTrace?.closeBlock("message");
  }

  function closeReasoning(): void {
    if (reasoningBlockId === undefined) return;
    record({ type: "thought_end", id: reasoningBlockId });
    reasoningBlockId = undefined;
    streamTrace?.closeBlock("thought");
  }

  /** Open (if needed) the assistant text block and emit the pure delta up to `target`. */
  function streamText(target: string): void {
    closeReasoning(); // a text chunk ends any open reasoning run (blocks never overlap)
    const delta = target.startsWith(textEmitted)
      ? target.slice(textEmitted.length)
      : target;
    if (!delta) return;
    if (textBlockId === undefined) {
      textBlockId = nextId("msg");
      record({ type: "message_start", id: textBlockId });
    }
    // V8 slices can retain the whole growing source string. Own only this delta's
    // code units before events, persistence and live queues keep it past this callback.
    const ownedDelta = Buffer.from(delta, "utf16le").toString("utf16le");
    record({ type: "message_delta", id: textBlockId, delta: ownedDelta });
    textEmitted = target.startsWith(textEmitted) ? target : textEmitted + delta;
    anyTextDelta = true;
  }

  /**
   * Stream the assistant text for the cumulative `accumulated`, with the leading startup banner
   * suppressed. Until the banner region resolves we emit nothing; afterwards we stream the body
   * past it. `body` is a prefix-growing view of the real answer, so `streamText`'s delta logic
   * stays correct.
   */
  function streamAssistantText(): void {
    if (bannerSettled) {
      // The banner is a stable leading prefix; stream everything past it.
      streamText(accumulated.slice(bannerEnd));
      return;
    }
    const { body, settled, start } = splitLeadingBanner(accumulated);
    if (!settled) return; // banner region still arriving — hold emission
    bannerSettled = true;
    bannerEnd = start;
    if (body) streamText(body);
  }

  /**
   * The one-shot path's progress signal for assistant text, which it coalesces instead of
   * recording. Matches the streaming path: the startup banner is not progress, so nothing counts
   * until the banner region resolves and real text follows it. After that, every chunk counts.
   */
  let oneShotTextStarted = false;
  function noteOneShotTextProgress(): void {
    if (!oneShotTextStarted) {
      const { body, settled } = splitLeadingBanner(accumulated);
      if (!settled || !body) return;
      oneShotTextStarted = true;
    }
    onProgress();
  }

  /** Open (if needed) the reasoning block and emit the pure delta up to `target`. */
  function streamReasoning(target: string): void {
    closeText(); // a reasoning chunk ends any open text run
    const delta = target.startsWith(reasoningEmitted)
      ? target.slice(reasoningEmitted.length)
      : target;
    if (!delta) return;
    if (reasoningBlockId === undefined) {
      reasoningBlockId = nextId("reason");
      record({ type: "thought_start", id: reasoningBlockId });
    }
    const ownedDelta = Buffer.from(delta, "utf16le").toString("utf16le");
    record({ type: "thought_delta", id: reasoningBlockId, delta: ownedDelta });
    reasoningEmitted = target.startsWith(reasoningEmitted)
      ? target
      : reasoningEmitted + delta;
  }

  function start(input: {
    prompt?: string;
    messages?: any[];
    sessionId?: string;
  }): void {
    sessionId = input.sessionId ?? init.sessionId;
    // Span-less mode (harness self-instruments): only track the trace id so the run can
    // report it; the harness emits the spans under the propagated parent.
    if (!emitSpans) {
      const m = /^00-([0-9a-f]{32})-/.exec(init.traceparent ?? "");
      runTraceId = m ? m[1] : undefined;
      if (runTraceId) {
        registerRunTarget(runTraceId, runId, {
          kind: "http",
          endpoint,
          authorization,
        });
        if (init.redactor) registerRunRedactor(runTraceId, init.redactor);
      }
      return;
    }
    // Tag the run id onto the start context BEFORE creating the root span, so onStart
    // attributes invoke_agent itself (and every descendant) to this run.
    const parent = withRunId(
      parentContext(init.traceparent) ?? context.active(),
      runId,
    );
    agentSpan = startRunSpan("invoke_agent", parent);
    agentSpan.setAttribute("openinference.span.kind", "AGENT");
    agentSpan.setAttribute("gen_ai.operation.name", "invoke_agent");
    agentSpan.setAttribute("gen_ai.agent.name", init.harness ?? "agent");
    // F-029/F-036: stamp the skills that actually materialized so a trace shows which skills
    // loaded (not just the author config echoed on the workflow span), under the recognized
    // `ag.meta.*` namespace. Agenta's OTel ingest strict-whitelists top-level `ag.*` keys and
    // relocates unrecognized ones (an `ag.agent.*` key) to `ag.unsupported.*`; `ag.meta` is a
    // free-form recognized bucket, the same place run/request metadata already lands.
    if (init.skills && init.skills.length > 0) {
      agentSpan.setAttribute("ag.meta.skills.loaded", init.skills);
      agentSpan.setAttribute("ag.meta.skills.count", init.skills.length);
    }
    if (init.skillsDropped && init.skillsDropped.length > 0) {
      agentSpan.setAttribute("ag.meta.skills.dropped", init.skillsDropped);
    }
    if (sessionId) {
      agentSpan.setAttribute("session.id", sessionId);
      agentSpan.setAttribute("gen_ai.conversation.id", sessionId);
    }
    setInputs(agentSpan, { prompt: input.prompt ?? "" }, capture);

    runTraceId = agentSpan.spanContext().traceId;
    registerRunTarget(runTraceId, runId, {
      kind: "http",
      endpoint,
      authorization,
    });
    if (init.redactor) registerRunRedactor(runTraceId, init.redactor);
    agentCtx = trace.setSpan(parent, agentSpan);

    turnSpan = startRunSpan("turn 0", agentCtx);
    turnSpan.setAttribute("openinference.span.kind", "CHAIN");
    turnSpan.setAttribute("pi.turn.index", 0);
    turnCtx = trace.setSpan(agentCtx, turnSpan);

    llmSpan = startRunSpan(modelId ? `chat ${modelId}` : "chat", turnCtx);
    llmSpan.setAttribute("openinference.span.kind", "LLM");
    llmSpan.setAttribute("gen_ai.operation.name", "chat");
    if (provider) llmSpan.setAttribute("gen_ai.system", provider);
    if (modelId) llmSpan.setAttribute("gen_ai.request.model", modelId);
    if (customConnection) llmSpan.setAttribute(CUSTOM_CONNECTION, true);
    setModelSelection(llmSpan, init.model, init.modelSubstituted);
    if (init.harness === "codex" && modelId) {
      // Codex-only: codex-acp reports no response model and its ACP usage carries no cost, so stamp the
      // resolved model as the response model too; the platform cost calculator reads ag.meta.response.model.
      // Scoped to codex so other harnesses' cost source is unchanged.
      llmSpan.setAttribute("gen_ai.response.model", modelId);
    }
    const inputMessages =
      input.messages && input.messages.length
        ? input.messages
        : [{ role: "user", content: input.prompt ?? "" }];
    emitInputMessages(llmSpan, inputMessages, capture);
  }

  function handleUpdate(update: any, admitted = false): void {
    const kind = update?.sessionUpdate;
    if (!kind || finished || (!admitted && !admitUpdate(update))) return;

    // Pi retrying a failed model call (the runner's pi-acp patch): progress for the run limits,
    // so a slow provider is not taken for a stuck harness, and nothing the person reads.
    if (kind === "session_info_update") {
      if (typeof update._meta?.piAcp?.retrying === "boolean") onProgress();
      return;
    }

    if (kind === "agent_message_chunk") {
      const t = acpBlockText(update.content);
      if (!t) return;
      // Pi streams pure deltas; Claude streams deltas plus a cumulative snapshot.
      // Replace when a chunk is a superset of what we have, append otherwise.
      const messageSnapshot = t.startsWith(accumulated);
      // Measure the NEW tail, not the chunk: a snapshot provider would otherwise report the
      // whole accumulated answer as this delta's size.
      streamTrace?.record(
        "message",
        messageSnapshot ? t.length - accumulated.length : t.length,
      );
      if (messageSnapshot) accumulated = t;
      else accumulated += t;
      // Live deltas run independent of span emission (text, not a span), so they flow even
      // when the harness self-instruments (emitSpans=false). `accumulated` is the cumulative
      // text, so the pure delta is its tail past what we already sent — minus the leading
      // startup banner, which is held back until the body begins (see streamAssistantText).
      if (sink) streamAssistantText();
      else noteOneShotTextProgress();
      return;
    }

    if (kind === "agent_thought_chunk") {
      const t = acpBlockText(update.content);
      if (!t) return;
      const thoughtSnapshot = t.startsWith(reasoningAccumulated);
      streamTrace?.record(
        "thought",
        thoughtSnapshot ? t.length - reasoningAccumulated.length : t.length,
      );
      if (thoughtSnapshot) reasoningAccumulated = t;
      else reasoningAccumulated += t;
      if (sink) streamReasoning(reasoningAccumulated);
      else onProgress();
      return;
    }

    if (kind === "tool_call") {
      const id = update.toolCallId;
      if (!id) return;
      // A tool call ends any open text/reasoning block (keeps streamed block boundaries
      // clean across text -> tool -> text interleaving). No-op on the one-shot path.
      closeText();
      closeReasoning();
      const name =
        acpToolName(update) || update.title || update.kind || "tool";
      let span: Span | undefined;
      if (emitSpans && turnCtx) {
        span = startRunSpan(`execute_tool ${name}`, turnCtx);
        span.setAttribute("openinference.span.kind", "TOOL");
        span.setAttribute("gen_ai.operation.name", "execute_tool");
        span.setAttribute("gen_ai.tool.name", String(name));
        span.setAttribute("gen_ai.tool.call.id", String(id));
        if (update.rawInput != null)
          setInputs(span, update.rawInput as Record<string, unknown>, capture);
      }
      // Emit the tool_call up front — the FE tool part, the HITL approval part, and the loop
      // breaker all attach to it, so it MUST surface before any approval/result for this id.
      // Pi often announces the call with absent/`{}` args and fills them on a later
      // `tool_call_update`; we refresh the input there (see below), never by delaying this.
      record({
        type: "tool_call",
        id: String(id),
        name: String(name),
        input: update.rawInput,
      });
      toolSpans.set(id, {
        span,
        name: String(name),
        inputJson: toolInputJson(update.rawInput),
      });
      // A tool_call can arrive already completed (status set up front).
      maybeCloseTool(id, update);
      return;
    }

    if (kind === "tool_call_update") {
      // The real args often land here, not on the initial `tool_call` — and they can land
      // INCREMENTALLY: a harness may stream a growing partial parse of the args (Pi does:
      // `{}` -> `{x:[""]}` -> the full args), and the announcement itself may already carry
      // an early partial delta.
      // Refresh the recorded input whenever the update carries genuinely NEW args (serialized
      // compare against the last-recorded input), so the final recorded tool_call always has
      // the args the executor actually ran with — a refresh-once / had-args-at-announce gate
      // records an early partial delta as the call's input (the #5064 fold-path bug). The
      // egress projects a repeat tool_call for a seen id as an input refresh (no new
      // tool-input-start), mirroring the gated approval-refresh path.
      const id = update.toolCallId;
      const entry = id ? toolSpans.get(id) : undefined;
      if (entry && hasToolArgs(update.rawInput)) {
        const nextJson = toolInputJson(update.rawInput);
        if (nextJson !== entry.inputJson) {
          if (entry.span)
            setInputs(
              entry.span,
              update.rawInput as Record<string, unknown>,
              capture,
            );
          record({
            type: "tool_call",
            id: String(id),
            name: entry.name,
            input: update.rawInput,
          });
          entry.inputJson = nextJson;
        }
      }
      maybeCloseTool(id, update);
      return;
    }

    if (kind === "usage_update") {
      // ACP usage_update carries `used` and `cost.amount`. `used` is the agent's CONTEXT-WINDOW
      // occupancy at this point in the turn, NOT the tokens this run spent, so it is dropped:
      // reporting it as a total produced runs shaped `input 0 / output 0 / total <context size>`.
      // The token split is not on the stream at all; it rides on the PromptResponse, which the
      // sandbox-agent engine reads and hands back through `setUsage`. Cost is the only run total
      // here, so an update without one carries nothing worth recording.
      // The ACP HTTP client reads notifications from SSE and the prompt response from the POST
      // body, so a reading can land after the engine settled the turn's usage.
      const cost = update.cost?.amount;
      if (typeof cost !== "number" || usageSettled) return;
      usage = {
        input: usage?.input ?? 0,
        output: usage?.output ?? 0,
        total: usage?.total ?? 0,
        cost,
      };
      // Claude's figure is the whole session's running total, not this turn's. The engine turns
      // it into the turn's share at the end (`setUsage`), so do not show it live.
      if (init.harness !== "claude") record({ type: "usage", ...usage });
    }
  }

  /** Close a tool span when the update marks it completed or failed. */
  function maybeCloseTool(id: string | undefined, update: any): void {
    if (!id) return;
    const entry = toolSpans.get(id);
    if (!entry) return;
    const streamed = acpStreamedOutput(update);
    if (streamed) entry.streamedOutput = (entry.streamedOutput ?? "") + streamed;
    const status = update?.status;
    if (status !== "completed" && status !== "failed") return;
    const out =
      acpToolContentText(update.content) ||
      entry.streamedOutput ||
      acpToolContentText(update.rawOutput) ||
      acpRawOutputText(update.rawOutput) ||
      acpExitCodeText(update);
    if (entry.span) {
      setOutput(entry.span, out, capture);
      if (status === "failed")
        entry.span.setStatus({ code: SpanStatusCode.ERROR });
      entry.span.end();
    }
    toolSpans.delete(id);
    // A failed close for a call the runner denied is a decline, not a breakage: stamp `denied`
    // so the egress projects `tool-output-denied`. The set is consumed so a later reuse of the
    // id (should one ever occur) is not mis-flagged.
    const denied = status === "failed" && deniedToolCallIds.delete(id);
    record({
      type: "tool_result",
      id,
      output: out,
      isError: status === "failed",
      ...(denied ? { denied: true } : {}),
    });
  }

  function markToolCallDenied(toolCallId: string | undefined): void {
    if (toolCallId) deniedToolCallIds.add(toolCallId);
  }

  // A call closed here may still reach a park seam a moment later; see `wasForceSettled`.
  const forceSettledToolCallIds = new Set<string>();
  function settleOpenToolCalls(
    isExcluded: (id: string) => boolean,
    message: string,
  ): void {
    for (const [id, entry] of [...toolSpans.entries()]) {
      if (isExcluded(id)) continue;
      if (entry.span) {
        entry.span.setStatus({ code: SpanStatusCode.ERROR });
        entry.span.end();
      }
      toolSpans.delete(id);
      forceSettledToolCallIds.add(id);
      record({ type: "tool_result", id, output: message, isError: true });
    }
  }

  /**
   * Stamp a run-level error (the user-facing message + the provider that failed) and an OTel
   * exception event so a trace carries the same diagnostic the HTTP response does (F-030).
   *
   * Two cases:
   *  - This tracer owns the agent span (emitSpans=true: Claude / gateway / Daytona) — stamp it
   *    directly, before finish() ends it.
   *  - The harness self-instruments (emitSpans=false: Pi emits its own spans in another process)
   *    and no valid native batch was received — emit a standalone error
   *    span as a child of the caller's traceparent, so the error still reaches the /invoke trace.
   * The standalone fallback is idempotent and best-effort: a second call or a tracing failure
   * must never break the run.
   */
  function recordError(message: string, errorProvider?: string): void {
    const text = message || "agent run failed";
    const stamp = (span: Span): void => {
      // F-036: use the recognized `ag.exception.*` namespace (a free-form recognized bucket)
      // rather than `ag.error.*`, which Agenta's OTel ingest relocates to `ag.unsupported.*`
      // (unrecognized top-level `ag.*` key). `message` mirrors the OTel exception event below.
      span.setAttribute("ag.exception.message", text);
      const failedProvider = errorProvider ?? provider;
      if (failedProvider)
        span.setAttribute("ag.exception.provider", failedProvider);
      span.recordException({ name: "AgentRunError", message: text });
      span.setStatus({ code: SpanStatusCode.ERROR, message: text });
    };
    try {
      if (agentSpan) {
        stamp(agentSpan);
        return;
      }
      // No owned span (harness self-instruments). Emit one standalone error span under the
      // caller's traceparent so the failure is visible in the /invoke trace.
      if (standaloneErrorRecorded) return;
      standaloneErrorRecorded = true;
      // Tag the run id onto the start context first, same as the emitSpans=true root, so onStart
      // attributes this span to THIS run (concurrent runs may have different targets).
      const parent = withRunId(
        parentContext(init.traceparent) ?? context.active(),
        runId,
      );
      const errSpan = startRunSpan("agent_error", parent);
      errSpan.setAttribute("openinference.span.kind", "AGENT");
      errSpan.setAttribute("gen_ai.operation.name", "invoke_agent");
      errSpan.setAttribute("gen_ai.agent.name", init.harness ?? "agent");
      if (usage && usage.total > 0)
        stampTokens(errSpan, {
          input: usage.input,
          output: usage.output,
          cacheRead: 0,
          cacheWrite: 0,
        });
      stamp(errSpan);
      // The standalone span shares the caller's trace id; make sure the run reports it so the
      // engine flushes this trace (a self-instrumenting run otherwise only tracked it from the
      // traceparent, which is the same id — but set it defensively if it was never resolved).
      runTraceId = runTraceId ?? errSpan.spanContext().traceId;
      registerRunTarget(runTraceId, runId, {
        kind: "http",
        endpoint,
        authorization,
      });
      // Register BEFORE end(): a root span with no in-process parent flushes synchronously
      // on end(), so the redactor/target must already be in their accumulators or this batch
      // escapes raw / falls back to the wrong target.
      if (init.redactor) registerRunRedactor(runTraceId, init.redactor);
      errSpan.end();
    } catch {
      // tracing must never break the run
    }
  }

  function finish(stopReason?: string): string {
    const text = stripStartupBanner(accumulated.trim());
    if (finished) return text;
    finished = true;
    // The event log is independent of span emission, so build its tail either way.
    closeText();
    closeReasoning();
    if (sink) {
      // Streaming path: the block deltas were already flushed, so do NOT re-emit the
      // coalesced message (that would double it). If the harness produced no token deltas
      // at all but there is text, synthesize a minimal start/delta/end so the consumer
      // always sees one uniform block shape regardless of harness streaming support.
      if (text && !anyTextDelta) {
        const id = nextId("msg");
        record({ type: "message_start", id });
        record({ type: "message_delta", id, delta: text });
        record({ type: "message_end", id });
      }
    } else {
      // One-shot path: coalesced events only (no per-token granularity to recover).
      if (text) record({ type: "message", text });
      const reasoning = reasoningAccumulated.trim();
      if (reasoning) record({ type: "thought", text: reasoning });
    }
    // Stamp the run's trace id on the turn's terminal event so a persisted transcript can link a
    // replayed turn back to its trace (undefined only in span-less mode with no valid traceparent).
    // Mark a non-completing turn's terminal record so a cold reload can tell it from a real turn
    // boundary (the FE adoption heuristic and hydration read this). A completed turn omits it.
    //
    // These non-completing outcomes must remain distinguishable from a normal finish in Postgres.
    // Keep an explicit allowlist so arbitrary harness reasons cannot leak into the record contract.
    record({
      type: "done",
      ...(stopReason === "paused" ||
      stopReason === "cancelled" ||
      stopReason === "error"
        ? { stopReason }
        : {}),
      ...(runTraceId ? { traceId: runTraceId } : {}),
    });
    if (!emitSpans) return text;
    if (llmSpan) {
      emitMessages(
        llmSpan,
        "llm.output_messages",
        [{ role: "assistant", content: text }],
        capture,
      );
      stampModelUsage(llmSpan);
      llmSpan.end();
      llmSpan = undefined;
    }
    for (const { span } of toolSpans.values()) span?.end();
    toolSpans.clear();
    if (turnSpan) {
      turnSpan.end();
      turnSpan = undefined;
    }
    if (agentSpan) {
      setOutput(agentSpan, text, capture);
      // The `chat` spans above own this run's usage; ingest rolls them up into this span.
      agentSpan.end();
      agentSpan = undefined;
    }
    agentCtx = undefined;
    turnCtx = undefined;
    return text;
  }

  return {
    start,
    handleUpdate,
    admitUpdate,
    emitEvent: (event) => {
      if (finished) return;
      // Error/done are engine-authored terminal records, not model output. Preserve them
      // after a breach so the turn has one visible, durable ending.
      if (
        event.type === "error" ||
        event.type === "done" ||
        outputBudget.accept(event)
      ) {
        record(event);
      }
    },
    finish,
    recordError,
    setUsage,
    setTokenDetail,
    flush: () => flushTrace(runTraceId, init.redactor, runId),
    traceId: () => runTraceId,
    output: () => accumulated,
    events: () => events,
    settleOpenToolCalls,
    openToolCallIds: () => [...toolSpans.keys()],
    wasForceSettled: (toolCallId) => forceSettledToolCallIds.has(toolCallId),
    markToolCallDenied,
    usage: () => usage,
  };
}
