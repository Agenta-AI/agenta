/**
 * Slice 1 of docs/design/online-redaction: the known-value pass wired at the runner's two
 * durable/exported sinks — the persisted transcript (WP1.4) and the exported OTel spans (WP1.5),
 * seeded from the per-run deny-set (WP1.1).
 *
 * The load-bearing case is the seed SOURCE. A run's provider keys ride the typed
 * `modelConnection.credentials` (and user MCP `connection.credentials`) on the wire and are
 * applied per run (`buildDaemonEnv`); they are never in the sidecar's own process env. A
 * redactor seeded only from process env would therefore look wired and catch nothing that
 * matters, so these tests plant a key that exists ONLY in the request and assert it is scrubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";

import {
  curatedEnvSecretValues,
  modelEnvironmentSecretValues,
  Redactor,
  sandboxVisibleSecretValues,
  seedForRun,
} from "../../src/redaction.ts";
import { sandboxKnownValues } from "../../src/engines/sandbox_agent/harness-trace-port.ts";
import { buildPersistingEmitter } from "../../src/sessions/persist.ts";
import { createSandboxAgentOtel } from "../../src/tracing/otel.ts";

/** A per-run provider key: a typed `modelConnection` credential, never in `process.env`. */
const PER_RUN_KEY = "sk-per-run-fake-key-DO-NOT-USE-a1b2c3d4e5f6";
/** A typed user HTTP-MCP header credential, also request-only material. */
const MCP_HEADER_KEY = "Bearer mcp-per-run-fake-DO-NOT-USE-f6e5d4";
/** The invoke caller's credential, which rides the OTLP auth header. */
const RUN_CREDENTIAL = "ApiKey ag-run-cred-9f8e7d6c5b4a";
const MOUNT_ACCESS_KEY = "mount-access-key-a1b2c3d4";
const MOUNT_SECRET_KEY = "mount-secret-placeholder-placeholder";
const MOUNT_SESSION_TOKEN = "mount-session-token-i9j0k1l2";
const AGENT_MOUNT_ACCESS_KEY = "agent-mount-access-key-m3n4o5p6";
const AGENT_MOUNT_SECRET_KEY = "agent-mount-secret-key-q7r8s9t0";
const AGENT_MOUNT_SESSION_TOKEN = "agent-mount-session-token-u1v2w3x4";

/** A request carrying this run's resolved typed credentials + run credential. */
const runRequest = {
  modelConnection: {
    provider: "openai",
    deployment: "direct",
    endpoint: { baseUrl: "https://api.openai.com/v1" },
    credentialMode: "env",
    credentials: [
      {
        binding: { kind: "environment", name: "OPENAI_API_KEY" },
        value: PER_RUN_KEY,
        usage: "opaque_http",
      },
    ],
  },
  mcpServers: [
    {
      name: "linear",
      connection: {
        type: "http",
        url: "https://mcp.linear.app/sse",
        credentials: [
          {
            binding: { kind: "header", name: "Authorization" },
            value: MCP_HEADER_KEY,
            usage: "opaque_http",
          },
        ],
      },
      policy: { tools: { mode: "all" } },
    },
  ],
  telemetry: {
    exporters: { otlp: { headers: { authorization: RUN_CREDENTIAL } } },
  },
};

const postedBodies: unknown[] = [];

vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
  postedBodies.push(init?.body ? JSON.parse(init.body as string) : undefined);
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});

beforeEach(() => {
  postedBodies.length = 0;
  // The per-run key must NOT be reachable from process env — that is the whole point.
  delete process.env.OPENAI_API_KEY;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The shared base prototype real exporters inherit `export` from (see otel-flush-export.test). */
function exportProtoOf(exporter: OTLPTraceExporter): SpanExporter {
  return Object.getPrototypeOf(Object.getPrototypeOf(exporter));
}

/** Capture the spans that would actually be shipped, after the sink's redaction pass. */
function captureExportedSpans(): ReadableSpan[] {
  const exported: ReadableSpan[] = [];
  const proto = exportProtoOf(
    new OTLPTraceExporter({ url: "http://127.0.0.1:1/v1/traces" }),
  );
  vi.spyOn(proto, "export").mockImplementation(
    (spans: ReadableSpan[], cb: (r: ExportResult) => void) => {
      exported.push(...spans);
      cb({ code: ExportResultCode.SUCCESS });
    },
  );
  return exported;
}

describe("seedForRun (WP1.1 — the deny-set source)", () => {
  it("seeds from the request's per-run secrets, which are NOT in process env", () => {
    expect(process.env.OPENAI_API_KEY).toBeUndefined();

    const redactor = seedForRun(runRequest);

    // The proof: the key is caught even though nothing in the process env holds it.
    expect(
      redactor.redactString(`key is ${PER_RUN_KEY}`, "test"),
    ).not.toContain(PER_RUN_KEY);
  });

  it("seeds an MCP connection's stored header values, but not its format headers", () => {
    const redactor = seedForRun({
      mcpServers: [
        {
          connection: {
            headers: {
              Authorization: "Bearer stored-header-value",
              "X-Env": "prod",
              Accept: "application/json",
            },
          },
        },
      ],
    });

    const shown = redactor.redactString(
      "stored-header-value prod application/json",
      "test",
    );

    expect(shown).not.toContain("stored-header-value");
    expect(shown).toContain("prod application/json");
  });

  it.each([
    { hidesKeys: false, known: ["stored-header-value"] },
    // The sandbox holds a placeholder there, so the real value must not be written into it.
    { hidesKeys: true, known: [] },
  ])(
    "hands Pi the stored MCP header values, keys hidden: $hidesKeys",
    ({ hidesKeys, known }) => {
      const request = {
        mcpServers: [
          {
            name: "search",
            connection: {
              type: "http" as const,
              url: "https://mcp.example.com/mcp",
              headers: { "X-Api-Key": "stored-header-value" },
            },
            policy: { tools: { mode: "all" as const } },
          },
        ],
      };

      expect(sandboxKnownValues(request, {}, hidesKeys)).toEqual(known);
    },
  );

  it("a process-env-only seed would MISS the per-run key (the cosmetic-fix failure mode)", async () => {
    const { seedFromEnv } = await import("../../src/redaction.ts");

    // seedFromEnv() with no per-run values sees only the process env — which never holds the
    // run's resolved provider key. This pins WHY seedForRun must be handed the request.
    const envOnly = seedFromEnv();
    expect(envOnly.redactString(`key is ${PER_RUN_KEY}`, "test")).toContain(
      PER_RUN_KEY,
    );

    // Seeded from the run, the same value is scrubbed.
    expect(
      seedForRun(runRequest).redactString(`key is ${PER_RUN_KEY}`, "test"),
    ).not.toContain(PER_RUN_KEY);
  });

  it("keeps approved public model bindings readable and unknown legacy bindings fail-safe", () => {
    expect(
      modelEnvironmentSecretValues({
        AWS_REGION: "eu-west-1",
        GOOGLE_CLOUD_PROJECT: "plain-project-name",
        LEGACY_GATEWAY_AUTH: "legacy-secret-value",
      }),
    ).toEqual(["legacy-secret-value"]);
  });

  it("keeps public model configuration and credential locator paths readable", () => {
    const adcPath = "/run/secrets/service-account";
    const serviceAccountJson = '{"private_key":"fake-private-key-DO-NOT-USE"}';
    const redactor = seedForRun({
      modelConnection: {
        environment: {
          AWS_REGION: "eu-west-1",
          GOOGLE_CLOUD_PROJECT: "plain-project-name",
        },
        credentials: [
          {
            binding: {
              kind: "environment",
              name: "GOOGLE_APPLICATION_CREDENTIALS",
            },
            value: adcPath,
            usage: "local_use",
          },
          {
            binding: {
              kind: "environment",
              name: "GOOGLE_APPLICATION_CREDENTIALS",
            },
            value: serviceAccountJson,
            usage: "local_use",
          },
        ],
      },
    });

    const ordinary = `region=eu-west-1 project=plain-project-name credentials=${adcPath}`;
    expect(redactor.redactString(ordinary, "test")).toBe(ordinary);
    expect(
      redactor.redactString(`credentials=${serviceAccountJson}`, "test"),
    ).not.toContain(serviceAccountJson);
  });

  it("does not infer that GOOGLE_APPLICATION_CREDENTIALS paths are secret values", () => {
    const adcPath = "/run/secrets/service-account";
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", adcPath);
    vi.stubEnv("OPENAI_API_KEY", PER_RUN_KEY);

    const values = curatedEnvSecretValues();
    expect(values).not.toContain(adcPath);
    expect(values).toContain(PER_RUN_KEY);
  });

  it("also seeds the run credential from the OTLP auth header", () => {
    const redactor = seedForRun(runRequest);
    expect(
      redactor.redactString(`called back with ${RUN_CREDENTIAL}`, "test"),
    ).not.toContain("ag-run-cred-9f8e7d6c5b4a");
  });

  it("seeds typed user HTTP-MCP header credentials", () => {
    const redactor = seedForRun(runRequest);
    expect(
      redactor.redactString(`header was ${MCP_HEADER_KEY}`, "test"),
    ).not.toContain(MCP_HEADER_KEY);
  });
});

describe("sandbox-visible redaction inputs", () => {
  it("returns all three credentials of the session mount and of each drive", () => {
    const values = sandboxVisibleSecretValues({
      mountCreds: {
        accessKey: MOUNT_ACCESS_KEY,
        secretKey: MOUNT_SECRET_KEY,
        sessionToken: MOUNT_SESSION_TOKEN,
      },
      drives: [
        {
          credentials: {
            accessKey: AGENT_MOUNT_ACCESS_KEY,
            secretKey: AGENT_MOUNT_SECRET_KEY,
            sessionToken: AGENT_MOUNT_SESSION_TOKEN,
          },
        },
      ],
    });

    expect(values).toEqual([
      MOUNT_ACCESS_KEY,
      MOUNT_SECRET_KEY,
      MOUNT_SESSION_TOKEN,
      AGENT_MOUNT_ACCESS_KEY,
      AGENT_MOUNT_SECRET_KEY,
      AGENT_MOUNT_SESSION_TOKEN,
    ]);
  });

  it("forces known-value redaction even when the process-wide mode is off", () => {
    vi.stubEnv("AGENTA_REDACTION_MODE", "off");
    const inherited = new Redactor().withKnownSecrets([MOUNT_SECRET_KEY]);
    const alwaysOn = new Redactor({ mode: "known" }).withKnownSecrets([
      MOUNT_SECRET_KEY,
    ]);

    expect(
      inherited.redactString(`credential=${MOUNT_SECRET_KEY}`, "test"),
    ).toContain(MOUNT_SECRET_KEY);
    expect(
      alwaysOn.redactString(`credential=${MOUNT_SECRET_KEY}`, "test"),
    ).not.toContain(MOUNT_SECRET_KEY);
  });
});

describe("persisted transcript sink (WP1.4)", () => {
  it("a per-run provider key echoed into a message never reaches the persisted record", async () => {
    const live: unknown[] = [];
    const { emit, flush } = buildPersistingEmitter(
      "sess-redact",
      () => RUN_CREDENTIAL,
      (e) => live.push(e),
      seedForRun(runRequest),
    );

    // The agent echoes the key back (a tool dumped the env, the model repeated it, ...).
    emit({ type: "message", text: `your key is ${PER_RUN_KEY} ok` });
    await flush();

    const body = postedBodies[0] as Record<string, unknown>;
    const persisted = JSON.stringify(body);
    expect(persisted).not.toContain(PER_RUN_KEY);
    expect(persisted).toContain("[ag:redacted");

    // The LIVE event the client/harness sees is untouched — we redact the durable copy, not the
    // in-memory conversation state.
    expect(live).toHaveLength(1);
    expect(JSON.stringify(live[0])).toContain(PER_RUN_KEY);
  });

  it("redacts the coalesced message text, not just whole-value leaves", async () => {
    const { emit, flush } = buildPersistingEmitter(
      "sess-redact-coalesced",
      () => RUN_CREDENTIAL,
      undefined,
      seedForRun(runRequest),
    );

    // The key arrives split across deltas; only the coalesced text carries it whole.
    emit({ type: "message_start", id: "m1" });
    emit({
      type: "message_delta",
      id: "m1",
      delta: `leaked ${PER_RUN_KEY.slice(0, 20)}`,
    });
    emit({
      type: "message_delta",
      id: "m1",
      delta: `${PER_RUN_KEY.slice(20)} done`,
    });
    emit({ type: "message_end", id: "m1" });
    await flush();

    const persisted = JSON.stringify(postedBodies[0]);
    expect(persisted).not.toContain(PER_RUN_KEY);
    expect(persisted).toContain("[ag:redacted");
  });

  it("scrubs a key inside tool-call arguments", async () => {
    const { emit, flush } = buildPersistingEmitter(
      "sess-redact-tool",
      () => RUN_CREDENTIAL,
      undefined,
      seedForRun(runRequest),
    );

    emit({
      type: "tool_call",
      id: "call_1",
      name: "bash",
      input: { command: `curl -H "auth: ${PER_RUN_KEY}" https://x` },
    });
    await flush();

    expect(JSON.stringify(postedBodies[0])).not.toContain(PER_RUN_KEY);
  });

  it("leaves ordinary user content and public model configuration untouched", async () => {
    const adcPath = "/run/secrets/service-account";
    const publicRegion = "eu-west-1";
    const redactor = seedForRun({
      ...runRequest,
      modelConnection: {
        ...runRequest.modelConnection,
        environment: { AWS_REGION: publicRegion },
        credentials: [
          ...runRequest.modelConnection.credentials,
          {
            binding: {
              kind: "environment",
              name: "GOOGLE_APPLICATION_CREDENTIALS",
            },
            value: adcPath,
            usage: "local_use",
          },
        ],
      },
    });
    const { emit, flush } = buildPersistingEmitter(
      "sess-redact-content",
      () => RUN_CREDENTIAL,
      undefined,
      redactor,
    );

    // A deliberately-pasted key-shaped string that is not a live secret must survive too.
    const userPasted = "sk-user-pasted-this-on-purpose-000";
    emit({
      type: "message",
      text: `sample=${userPasted} region=${publicRegion} credentials=${adcPath}`,
    });
    await flush();

    const persisted = JSON.stringify(postedBodies[0]);
    expect(persisted).toContain(userPasted);
    expect(persisted).toContain(publicRegion);
    expect(persisted).toContain(adcPath);
    expect(persisted).not.toContain("[ag:redacted");
  });
});

describe("exported span sink (WP1.5)", () => {
  it("a per-run provider key never reaches the exported span attributes", async () => {
    const exported = captureExportedSpans();

    const otel = createSandboxAgentOtel({
      harness: "claude",
      model: "anthropic/claude-haiku",
      emitSpans: true,
      endpoint: "http://127.0.0.1:1/v1/traces",
      // captureContent left at its default (ON) — the fix is to scrub secrets from captured
      // content, not to stop capturing it.
      redactor: seedForRun(runRequest),
    });

    otel.start({ prompt: `use my key ${PER_RUN_KEY} please` });
    otel.recordError(`auth failed for key ${PER_RUN_KEY}`);
    otel.finish();
    await otel.flush();

    expect(exported.length).toBeGreaterThan(0);
    const attrs = JSON.stringify(exported.map((s) => s.attributes));
    expect(attrs).not.toContain(PER_RUN_KEY);
    expect(attrs).toContain("[ag:redacted");
  });

  it("still captures content by default — the prompt is present, only the secret is scrubbed", async () => {
    const exported = captureExportedSpans();

    const otel = createSandboxAgentOtel({
      harness: "claude",
      model: "anthropic/claude-haiku",
      emitSpans: true,
      endpoint: "http://127.0.0.1:1/v1/traces",
      redactor: seedForRun(runRequest),
    });

    otel.start({
      prompt: `summarize the quarterly report using ${PER_RUN_KEY}`,
    });
    otel.finish();
    await otel.flush();

    const attrs = JSON.stringify(exported.map((s) => s.attributes));
    // User content survives (trace viewing keeps working); the secret does not.
    expect(attrs).toContain("summarize the quarterly report");
    expect(attrs).not.toContain(PER_RUN_KEY);
  });

  it("without a redactor the span still exports (no behavior change for an unseeded run)", async () => {
    const exported = captureExportedSpans();

    const otel = createSandboxAgentOtel({
      harness: "claude",
      model: "anthropic/claude-haiku",
      emitSpans: true,
      endpoint: "http://127.0.0.1:1/v1/traces",
    });

    otel.start({ prompt: "hello" });
    otel.finish();
    await otel.flush();

    expect(exported.length).toBeGreaterThan(0);
  });

  it("a secret recorded via recordException/setStatus (the error path) is scrubbed from span EVENTS and the STATUS message, not just attributes", async () => {
    const exported = captureExportedSpans();

    const otel = createSandboxAgentOtel({
      harness: "claude",
      model: "anthropic/claude-haiku",
      emitSpans: true,
      endpoint: "http://127.0.0.1:1/v1/traces",
      redactor: seedForRun(runRequest),
    });

    otel.start({ prompt: "hi" });
    // recordError() both records an OTel exception EVENT (message lands in
    // event.attributes["exception.message"]) and calls setStatus({ message }) — the two extra
    // copies a redactor scoped to span.attributes alone would miss.
    otel.recordError(`auth failed for key ${PER_RUN_KEY}`, "anthropic");
    otel.finish();
    await otel.flush();

    expect(exported.length).toBeGreaterThan(0);
    const agentSpan = exported.find((s) => s.name === "invoke_agent");
    expect(agentSpan).toBeTruthy();

    const eventAttrs = JSON.stringify(
      agentSpan!.events.map((e) => e.attributes),
    );
    expect(eventAttrs).not.toContain(PER_RUN_KEY);
    expect(eventAttrs).toContain("[ag:redacted");

    expect(agentSpan!.status.message ?? "").not.toContain(PER_RUN_KEY);
    expect(agentSpan!.status.message ?? "").toContain("[ag:redacted");
  });

  it("two overlapping runs sharing one trace id: both runs' secrets stay redacted across every flushed batch, even after the first run's flushTrace call", async () => {
    const exported = captureExportedSpans();
    // A distributed trace shared by two concurrent runs (e.g. a workflow that fans out two
    // agent calls under the same caller traceparent).
    const sharedTraceparent = `00-${"c".repeat(32)}-${"1".repeat(16)}-01`;

    const SECRET_A = "sk-run-a-fake-secret-1111111111111111";
    const SECRET_B = "sk-run-b-fake-secret-2222222222222222";

    const runA = createSandboxAgentOtel({
      harness: "claude",
      model: "anthropic/claude-haiku",
      emitSpans: false, // span-less: only recordError's standalone-span path emits here
      endpoint: "http://127.0.0.1:1/v1/traces",
      traceparent: sharedTraceparent,
      redactor: seedForRun({
        modelConnection: { credentials: [{ value: SECRET_A }] },
      }),
    });
    const runB = createSandboxAgentOtel({
      harness: "claude",
      model: "anthropic/claude-haiku",
      emitSpans: false,
      endpoint: "http://127.0.0.1:1/v1/traces",
      traceparent: sharedTraceparent,
      redactor: seedForRun({
        modelConnection: { credentials: [{ value: SECRET_B }] },
      }),
    });

    runA.start({ prompt: "a" });
    runB.start({ prompt: "b" });

    // Run A ends and flushes FIRST. Its standalone error span (a local root, no in-process
    // parent under this shared trace id) triggers an immediate flush of THIS batch.
    runA.recordError(`run a leaked ${SECRET_A}`, "anthropic");
    await runA.flush();

    // Run B ends and flushes SECOND, on the SAME trace id. Before the fix, run A's flush
    // deleted the trace's single redactor slot, so this batch would export B's secret raw.
    runB.recordError(`run b leaked ${SECRET_B}`, "anthropic");
    await runB.flush();

    expect(exported.length).toBeGreaterThanOrEqual(2);
    const allText = JSON.stringify(
      exported.map((s) => ({
        attrs: s.attributes,
        events: s.events,
        status: s.status,
      })),
    );
    expect(allText).not.toContain(SECRET_A);
    expect(allText).not.toContain(SECRET_B);
    expect(allText).toContain("[ag:redacted");
  });
});
