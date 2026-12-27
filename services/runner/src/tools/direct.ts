/**
 * Direct-call tool transport (direct-call tools, Phase 2).
 *
 * A resolved callback tool can carry a `call` descriptor instead of a `callRef`. When it does,
 * the runner calls that Agenta endpoint DIRECTLY — reference tools (a stored workflow invoked as
 * a tool) and platform tools (an existing Agenta endpoint exposed to the harness) — instead of
 * routing through the shared `/tools/call` gateway. Only gateway (Composio) tools still route
 * through `/tools/call`, because only the server can read the Composio secret.
 *
 * This module owns the three pieces of a direct call so both dispatch paths share one
 * implementation:
 *  - `assembleBody`  — merge the model's args with the server-fixed `body` and the run-context
 *    `context` binding (Phase 3a) per the body-assembly rules in the design.
 *  - `directCallUrl` — the SSRF guard: validate the method + path and bind the origin to the run's
 *    own Agenta, so the descriptor (untrusted input) can never reach a non-Agenta host.
 *  - `callDirect`    — the actual HTTP round-trip, reusing the run's caller credential.
 *
 * In this phase it is called only from `tools/relay.ts` `executeRelayedTool` — the live host path
 * for both local and Daytona, because both call sites relay every tool call to the host. The
 * symmetric `tools/dispatch.ts` `runResolvedTool` host-direct branch is deferred until the
 * gateway-refactor lane lands (see the PR notes); the in-sandbox child never makes the call.
 */
import { describeFailedAnswer } from "./failure-log.ts";
import type { ResolvedToolSpec, RunContext } from "../protocol.ts";
import { TOOL_CALL_TIMEOUT_MS } from "./callback.ts";
import {
  RunCredentialExpiredError,
  isExpiredSignatureResponse,
} from "./run-credential.ts";
import { headCut } from "../text-cut.ts";

/** The resolved `call` descriptor (see `ResolvedToolSpec.call`). */
export type DirectCall = NonNullable<ResolvedToolSpec["call"]>;

/** The prefix every `call.context` value carries: `"$ctx.<dotted.path>"` (see `RunContext`). */
const CTX_TOKEN_PREFIX = "$ctx.";

/** Methods a direct call may use. The descriptor is untrusted, so this is an allowlist. */
const DIRECT_CALL_METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);

/**
 * Object keys that must never be written through a dotted path or a merge: assigning to them
 * mutates the prototype chain (prototype pollution). Rejected in `deepSet` and skipped in
 * `deepMerge`.
 */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** A non-null, non-array object. Used so merges/sets only recurse into real maps. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Deep-set `value` at a dotted `path` in `target`, creating intermediate objects. Each segment is
 * validated: empty segments and prototype-polluting keys (`__proto__`/`constructor`/`prototype`)
 * are rejected. An intermediate that is not a plain object is replaced with one.
 */
export function deepSet(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const parts = path.split(".");
  for (const part of parts) {
    if (!part) throw new Error(`invalid empty segment in path '${path}'`);
    if (UNSAFE_KEYS.has(part)) {
      throw new Error(`unsafe path segment '${part}' in '${path}'`);
    }
  }
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    // Literal comparisons (not UNSAFE_KEYS.has) — CodeQL only models these as sanitizers
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error(`unsafe path segment '${key}' in '${path}'`);
    }
    if (!isPlainObject(cursor[key])) cursor[key] = {};
    cursor = cursor[key] as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1];
  if (leaf === "__proto__" || leaf === "constructor" || leaf === "prototype") {
    throw new Error(`unsafe path segment '${leaf}' in '${path}'`);
  }
  cursor[leaf] = value;
}

/**
 * Delete the value at a dotted `path` in `target`, if present. Each segment is validated the same
 * way `deepSet` does (no empty segments, no prototype-polluting keys), so this can never reach
 * through the prototype chain. A path whose parent is missing or not a plain object is a no-op.
 */
export function deepDelete(
  target: Record<string, unknown>,
  path: string,
): void {
  const parts = path.split(".");
  for (const part of parts) {
    if (!part) throw new Error(`invalid empty segment in path '${path}'`);
    if (UNSAFE_KEYS.has(part)) {
      throw new Error(`unsafe path segment '${part}' in '${path}'`);
    }
  }
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cursor[parts[i]];
    if (!isPlainObject(next)) return;
    cursor = next;
  }
  delete cursor[parts[parts.length - 1]];
}

/**
 * Recursively merge `overlay` onto `base`. `overlay` WINS on every conflict (so server-fixed
 * fields override the model's args); two plain objects at the same key merge, anything else
 * replaces. Prototype-polluting keys in `overlay` are skipped. Returns a new object; inputs are
 * not mutated.
 */
export function deepMerge(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(overlay)) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key] as Record<string, unknown>, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Resolve a `call.context` token (`"$ctx.<dotted.path>"`) against the run's `runContext` blob.
 *
 * The descriptor is untrusted, so a malformed token (one that does not start with `$ctx.`) returns
 * `undefined`. A path that does not resolve in the blob (no `runContext`, a missing sub-object, or
 * a missing key) also returns `undefined`. `assembleBody` treats that as a hard binding failure so
 * self-targeting direct calls cannot silently drop their hidden target field.
 *
 * Traversal follows ONLY own, safe keys: an unsafe segment (`__proto__`/`constructor`/`prototype`)
 * or a key inherited from the prototype chain returns `undefined`, so a crafted token can never
 * resolve a value outside the run-context blob.
 */
export function resolveCtxToken(
  runContext: RunContext | undefined,
  token: string,
): unknown {
  if (typeof token !== "string" || !token.startsWith(CTX_TOKEN_PREFIX)) {
    return undefined;
  }
  if (!runContext) return undefined;
  const path = token.slice(CTX_TOKEN_PREFIX.length);
  if (!path) return undefined;
  let cursor: unknown = runContext;
  for (const part of path.split(".")) {
    if (!part || UNSAFE_KEYS.has(part)) return undefined;
    if (!isPlainObject(cursor)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cursor, part)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function readParam(source: Record<string, unknown>, path: string): unknown {
  let cursor: unknown = source;
  for (const part of path.split(".")) {
    if (!part || UNSAFE_KEYS.has(part)) return undefined;
    if (!isPlainObject(cursor)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cursor, part)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

/**
 * The `{name}` path-parameter tokens declared in a direct-call path (names may be dotted, e.g.
 * `{a.b}`). Callers strip these from the POST body after they have been substituted into the URL,
 * so an endpoint whose request model expects the identifier only in the route does not reject the
 * leftover key (e.g. `/api/triggers/schedules/{id}/stop` must not also send `id` in the body).
 */
export function pathParamNames(path: unknown): string[] {
  if (typeof path !== "string") return [];
  const names: string[] = [];
  for (const match of path.matchAll(/\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g)) {
    names.push(match[1]);
  }
  return names;
}

function substitutePathParams(
  path: unknown,
  params: Record<string, unknown>,
): string {
  if (typeof path !== "string") return String(path);
  return path.replace(
    /\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g,
    (_match, name: string) => {
      const value = readParam(params, name);
      if (value === undefined || value === null) {
        throw new Error(`direct-call path parameter '{${name}}' is missing`);
      }
      if (!["string", "number", "boolean"].includes(typeof value)) {
        throw new Error(
          `direct-call path parameter '{${name}}' must be scalar`,
        );
      }
      return encodeURIComponent(String(value));
    },
  );
}

/**
 * Build the request body for a direct call from the model's `params` and the descriptor.
 *
 * Merge order (later wins):
 *  1. The model's args, placed at `call.args_into` (a dotted deep-set path, e.g. `data.inputs`
 *     for a reference invoke) or, when absent, merged at the body root. Non-object args with no
 *     `args_into` have nowhere safe to land at the root, so they are dropped.
 *  2. `call.body` — static server-fixed fields baked at resolve time (e.g. a reference's
 *     `references.workflow_revision.id`). These OVERLAY the model's args, so the model can never
 *     retarget or override a fixed field.
 *  3. `call.context` — the run-context binding (`{ bodyPath: "$ctx.<key>" }`), filled LAST so a
 *     bound field always wins over both the model's args and the static `body`. Each token resolves
 *     against the run's `runContext` (delivered on `/run`); a token that does not resolve THROWS
 *     (fail closed; see applyContextBindings), and the model never sees or sets a bound field.
 *     This is how a self-targeting tool gets its own trace/variant server-side.
 */
export function assembleBody(
  call: DirectCall,
  params: unknown,
  runContext?: RunContext,
  toolName?: string,
): Record<string, unknown> {
  // 1. Model args, at args_into (deep-set) or the root.
  let body: Record<string, unknown> = {};
  const args = params ?? {};
  if (call.args_into) {
    deepSet(body, call.args_into, args);
  } else if (isPlainObject(args)) {
    body = { ...args };
  }
  // 2. Server-fixed fields win over the model's args.
  if (call.body) body = deepMerge(body, call.body);
  // 3. Run-context binding wins over everything (filled LAST). For each [bodyPath, token] in
  //    call.context, the field is owned by run context alone: first clear whatever the model's args
  //    or the static `body` put at that path, then deep-set the resolved value. A missing binding
  //    value fails closed instead of silently no-oping; direct calls that declare context require
  //    that context to target the platform safely. deepDelete / deepSet are prototype-pollution-safe
  //    and reject unsafe path segments.
  if (call.context) {
    for (const [bodyPath, token] of Object.entries(call.context)) {
      deepDelete(body, bodyPath);
      const value = resolveCtxToken(runContext, token);
      if (value === undefined) {
        throw new Error(
          `missing run-context value for direct-call binding '${bodyPath}'` +
            (toolName ? ` for tool '${toolName}'` : ""),
        );
      }
      deepSet(body, bodyPath, value);
    }
  }
  return body;
}

/**
 * Remove the model-authored arguments that exist for the human, not for the endpoint.
 *
 * A builder tool call may carry an ephemeral `description`: one or two sentences saying what the
 * call does and why (R12). The frontend shows it beside the call, so it must survive in the
 * RECORDED call. It must never reach the API, because no endpoint has a field for it and an
 * ephemeral note must not become part of the audit trail by accident.
 *
 * So the strip happens here, at dispatch, and not earlier. Both dispatch modes call this before
 * they build a request: the direct call before `assembleBody`, and the gateway call before it
 * posts to `/tools/call`. Stripping before `args_into` matters — with `args_into` set, every model
 * argument is deep-set at that path, so a description left in place would land INSIDE the payload
 * object (e.g. `schedule.description`) and silently overwrite a real field.
 *
 * Only TOP-LEVEL names are removed. The list is a closed catalog value, never model input, but
 * keeping it top-level-only means a nested field with the same name is always safe.
 *
 * Returns `args` unchanged when there is nothing to strip, so the common path allocates nothing.
 */
export function stripEphemeralArgs(
  args: unknown,
  ephemeralArgs: string[] | undefined,
): unknown {
  return resolveEphemeralArgs(args, ephemeralArgs).args;
}

/** The schema marker a payload property carries to say it is the ephemeral note, not a field. */
export const EPHEMERAL_SCHEMA_MARKER = "x-ag-ephemeral";

/**
 * Whether the endpoint declares a REAL field of this name inside this payload object.
 *
 * This is the guard that makes the lift safe to apply by rule rather than by tool name. Four
 * platform ops carry a genuine `description` inside their payload (`create_schedule` and friends),
 * and today none of them accepts the ephemeral one, so the two sets do not overlap. That is an
 * accident of the current catalog and not an invariant anybody enforces, so the runner checks the
 * advertised schema instead of trusting it: a declared field is the endpoint's, and it is never
 * lifted or removed.
 *
 * An UNKNOWN payload schema also refuses the lift. A rejected call is visible and recoverable; a
 * silently deleted field is neither, so the tie goes to leaving the arguments alone.
 */
function payloadDeclaresField(
  schema: Record<string, unknown> | undefined,
  payloadKey: string,
  name: string,
): "declared" | "absent" | "unknown" {
  const properties = schema?.properties;
  if (!isPlainObject(properties)) return "unknown";
  const payload = properties[payloadKey];
  if (!isPlainObject(payload)) return "unknown";
  const fields = payload.properties;
  if (!isPlainObject(fields)) return "unknown";
  if (!Object.prototype.hasOwnProperty.call(fields, name)) return "absent";
  // A property the catalog marks ephemeral is ADVERTISED but not a field. The schema tolerates the
  // position models keep writing to, so the call validates instead of being refused, and the note
  // is still lifted out and never dispatched. Only a literal `true` opts in: a missing or falsy
  // marker leaves the property a genuine field, which is what protects `create_schedule` and the
  // three other ops whose payload `description` really is persisted.
  const field = fields[name];
  if (isPlainObject(field) && field[EPHEMERAL_SCHEMA_MARKER] === true) {
    return "absent";
  }
  return "declared";
}

/** What the ephemeral pass found, beyond the arguments it hands to the dispatch. */
export interface EphemeralArgsResolution {
  /** The arguments to dispatch: every ephemeral name removed, at the top level and one below it. */
  args: unknown;
  /**
   * Ephemeral values the model wrote INSIDE a payload object, with nothing at the top level.
   * Keyed by ephemeral name, with the payload key it came from, so a caller can log or record it.
   */
  lifted: Array<{ name: string; from: string; value: unknown }>;
  /** Nested values discarded because the top level already carried the same name. */
  shadowed: Array<{ name: string; from: string }>;
}

/**
 * The ephemeral pass: strip, and lift a misplaced value out of a payload object.
 *
 * WHY THE LIFT EXISTS. `description` is ephemeral and belongs at the TOP level of the call. Models
 * write it one level down instead, inside the payload object, and the two that do this are not
 * moved by any wording we measured (371 trials). The endpoint's schema is closed, so a nested
 * `description` is not merely ignored: the call is REJECTED, the agent reads a validation error,
 * and a build stops for a note that was never meant to reach the API at all.
 *
 * Lifting it costs nothing and ends the class. The value is reported to the caller as the call's
 * description, exactly as a top-level one, and removed from the payload before dispatch.
 *
 * DEPTH ONE, AND NEVER DEEPER. Only a DIRECT child of a top-level object is eligible. Real fields
 * named `description` do exist further down (a skill inside `parameters.agent.skills[]` carries
 * one, and a user asked for it), so a deeper walk would silently delete content the human meant to
 * commit. No `accepts_description` op today has a real `description` field at depth one, which is
 * exactly why the misplaced note is a rejection rather than an overwrite.
 *
 * SPEC-DRIVEN, NOT NAME-DRIVEN. This reads only `spec.ephemeralArgs`, so an op that gains
 * `accepts_description` later inherits the lift with no code change here, and a tool without it is
 * untouched.
 *
 * TOP LEVEL WINS. A model that writes both has already said what it meant in the right place; the
 * nested copy is dropped and reported so it is visible rather than silent.
 *
 * THE LIMIT, STATED. On Pi this only helps once the catalog schema permits the nested position,
 * because Pi validates against the advertised schema in its own process and rejects the call
 * before the runner ever sees it. On Claude and Codex nothing validates client-side, so the lift
 * fixes the class immediately.
 */
export function resolveEphemeralArgs(
  args: unknown,
  ephemeralArgs: string[] | undefined,
  inputSchema?: Record<string, unknown>,
): EphemeralArgsResolution {
  const lifted: EphemeralArgsResolution["lifted"] = [];
  const shadowed: EphemeralArgsResolution["shadowed"] = [];
  if (!ephemeralArgs || ephemeralArgs.length === 0) return { args, lifted, shadowed };
  if (!isPlainObject(args)) return { args, lifted, shadowed };

  const source = args as Record<string, unknown>;
  // Every top-level payload object, in the order the model wrote them. Arrays are not payload
  // objects: a positional element carries no field the note could be mistaken for.
  const payloadKeys = Object.keys(source).filter((key) =>
    isPlainObject(source[key]),
  );

  for (const name of ephemeralArgs) {
    const topHas = Object.prototype.hasOwnProperty.call(source, name);
    const nestedIn = payloadKeys.filter(
      (key) =>
        Object.prototype.hasOwnProperty.call(
          source[key] as Record<string, unknown>,
          name,
        ) &&
        // Only a value the endpoint has no field for can be the misplaced note.
        payloadDeclaresField(inputSchema, key, name) === "absent",
    );
    if (!topHas && nestedIn.length > 0) {
      // The first is the lifted one. More than one is pathological rather than meaningful, so the
      // rest are reported as shadowed instead of being guessed between or silently kept.
      const [first, ...rest] = nestedIn;
      lifted.push({
        name,
        from: first,
        value: (source[first] as Record<string, unknown>)[name],
      });
      for (const key of rest) shadowed.push({ name, from: key });
    } else {
      for (const key of nestedIn) shadowed.push({ name, from: key });
    }
  }

  const removeTop = ephemeralArgs.filter((name) =>
    Object.prototype.hasOwnProperty.call(source, name),
  );
  const touchedPayloads = new Set(
    [...lifted, ...shadowed].map((entry) => entry.from),
  );
  if (removeTop.length === 0 && touchedPayloads.size === 0) {
    return { args, lifted, shadowed };
  }

  const next = { ...source };
  for (const name of removeTop) delete next[name];
  for (const key of touchedPayloads) {
    const payload = { ...(next[key] as Record<string, unknown>) };
    for (const name of ephemeralArgs) delete payload[name];
    next[key] = payload;
  }
  return { args: next, lifted, shadowed };
}

export function applyContextBindings(
  args: unknown,
  bindings: Record<string, string>,
  runContext?: RunContext,
): Record<string, unknown> {
  const body: Record<string, unknown> = isPlainObject(args)
    ? (structuredClone(args) as Record<string, unknown>)
    : {};
  for (const [argPath, token] of Object.entries(bindings)) {
    deepDelete(body, argPath);
    const value = resolveCtxToken(runContext, token);
    if (value === undefined) {
      throw new Error(
        `missing run-context value for tool binding '${argPath}'`,
      );
    }
    deepSet(body, argPath, value);
  }
  return body;
}

/**
 * Validate the descriptor and build the absolute URL to call. The `call` is untrusted input, so
 * this is the SSRF guard, and it makes NO assumption about where the Agenta API is mounted:
 *  - `method` must be on the allowlist (GET/POST/PUT/DELETE);
 *  - `path` must be a single absolute-path reference — a string starting with exactly one `/`
 *    (no scheme, no protocol-relative `//host`, no backslashes, no whitespace/CRLF, no literal
 *    `..` traversal);
 *  - the path is RESOLVED against the origin of the run's own `callbackEndpoint` (the `/tools/call`
 *    URL the gateway already uses), and the resolved origin must equal that origin — a true
 *    host-lock, so a tool can never reach a non-Agenta host even via a percent-encoded escape
 *    (`/api/%2e%2e/...`) that URL-normalizes to another path;
 *  - the resolved path must stay under the callback's MOUNT — the callback path minus its trailing
 *    `/tools/call` (e.g. `/api` for `https://host/api/tools/call`, or `` for an OSS self-host at
 *    `http://host:8000/tools/call`). A non-empty mount must contain the path, so a normalized
 *    escape out of the API surface is rejected; an empty mount (API at the origin root) relies on
 *    the host-lock alone. Deriving the mount instead of hard-coding `/api` is what lets this work
 *    on a self-host where the API is not under `/api`.
 */
export function directCallUrl(
  callbackEndpoint: string,
  call: DirectCall,
  params: Record<string, unknown> = {},
): string {
  if (!DIRECT_CALL_METHODS.has(call.method)) {
    throw new Error(
      `direct-call method '${call.method}' is not allowed (GET/POST/PUT/DELETE only)`,
    );
  }
  const path = substitutePathParams(call.path, params);
  // A single absolute-path reference: a string starting with exactly one `/`. Rejects non-strings,
  // scheme-qualified URLs (`https://…` does not start with `/`) and protocol-relative `//host`.
  if (typeof path !== "string" || path[0] !== "/" || path[1] === "/") {
    throw new Error(
      `direct-call path '${path}' must be an absolute path starting with a single '/'`,
    );
  }
  // Reject the obvious traversal/encoding tricks up front (defense in depth; the host-lock and
  // mount check below also catch a normalized escape).
  if (path.includes("..") || path.includes("\\") || /\s/.test(path)) {
    throw new Error(`direct-call path '${path}' is not a safe relative path`);
  }
  let base: URL;
  try {
    base = new URL(callbackEndpoint);
  } catch {
    throw new Error(
      `cannot derive Agenta origin from callback endpoint '${callbackEndpoint}'`,
    );
  }
  if (base.origin === "null") {
    throw new Error(
      `callback endpoint '${callbackEndpoint}' has no usable origin`,
    );
  }
  // Resolve against the callback origin and host-lock: the resolved origin must equal it. This
  // binds every direct call to the run's own Agenta, whatever the path normalizes to.
  let resolved: URL;
  try {
    resolved = new URL(path, base.origin);
  } catch {
    throw new Error(`direct-call path '${path}' is not a valid path`);
  }
  if (resolved.origin !== base.origin) {
    throw new Error(
      `direct-call path '${path}' resolves outside the run's Agenta origin`,
    );
  }
  // Confine to the callback's mount (the callback path minus a trailing `/tools/call`). An empty
  // mount (API at the root) imposes no prefix; a non-empty mount must contain the resolved path,
  // so a normalized escape like `/api/%2e%2e/admin` -> `/admin` is rejected.
  const CALLBACK_PATH_SUFFIX = "/tools/call";
  const mount = base.pathname.endsWith(CALLBACK_PATH_SUFFIX)
    ? base.pathname.slice(0, -CALLBACK_PATH_SUFFIX.length)
    : "";
  if (
    mount &&
    resolved.pathname !== mount &&
    !resolved.pathname.startsWith(`${mount}/`)
  ) {
    throw new Error(
      `direct-call path '${path}' is outside the Agenta API mount '${mount}'`,
    );
  }
  return resolved.toString();
}

/** Contract: what the model may read out of a failed call, in characters. */
export const MAX_ERROR_DETAIL_CHARS = 2000;

/**
 * The `detail` of an Agenta error envelope, or undefined when the body is not one.
 *
 * WHY THIS DOES NOT LEAK. Every `callDirect` URL comes from `directCallUrl`, which locks the
 * origin to the run's own Agenta and confines the path to its API mount. The one remaining call
 * site (the relay's `call` branch) uses it, so the responder is always our own API. The
 * config-text reader was the second until the API migration moved it to the `/tools/call` seam;
 * its failures now arrive as the handler envelope through `callAgentaTool` instead of through
 * this function.
 * `detail` is the one field that API puts a caller-facing reason in: a string for the git
 * exceptions, an object carrying `code`, `message` and `next_step` for a change-set refusal or a
 * revision conflict, a list for a FastAPI validation error.
 *
 * WHY IT IS STILL SHAPE-GATED. Our origin can sit behind a proxy or a load balancer, and those
 * answer with HTML or with JSON of their own. A body that is not an object carrying a usable
 * `detail` therefore keeps the redacted message, so an upstream the runner did not write can put
 * nothing in front of the model. Passing the body through for every 4xx would fail that case, and
 * a 5xx page can carry an internal hostname or a stack trace.
 *
 * WHY IT MATTERS. Without it the model reads `HTTP 422` and nothing else. The change-set engine
 * answers a wrong target or a duplicate key with a code and a next step precisely so the agent can
 * recover by itself, and the redaction was throwing that away one layer above it.
 */
export function agentaErrorDetail(bodyText: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed) || !("detail" in parsed)) return undefined;
  const detail = parsed.detail;
  if (detail === null || detail === undefined) return undefined;
  // A string reads better unquoted. Anything else goes back out as it arrived, because the
  // structure IS the information the model needs.
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  if (!text) return undefined;
  return text.length > MAX_ERROR_DETAIL_CHARS
    ? `${headCut(text, MAX_ERROR_DETAIL_CHARS)} (truncated)`
    : text;
}

/**
 * One direct call to an Agenta endpoint. Reuses the run's caller credential (`authorization`),
 * combines an optional caller `signal` with the per-tool timeout, and returns the response text
 * verbatim for the model. Throws on a transport error or a non-2xx status; callers turn the throw
 * into a tool-error result so the model loop continues.
 *
 * The response is returned as-is (the body text). Endpoint-specific result shaping — e.g. lifting
 * a reference invoke's `data.outputs` + `trace_id` — is Phase 4, when the reference resolver
 * starts emitting `call`.
 */
export async function callDirect(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  authorization: string | undefined,
  body: Record<string, unknown>,
  options: { signal?: AbortSignal; runKind?: string; toolName?: string } = {},
): Promise<string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (authorization) headers["authorization"] = authorization;
  if (options.runKind) headers["x-agenta-run-kind"] = options.runKind;

  const toolLabel = `${options.toolName ?? "unnamed"} ${method}`;
  const timeoutSignal = AbortSignal.timeout(TOOL_CALL_TIMEOUT_MS);
  const anyOf = (AbortSignal as any).any;
  const combined =
    options.signal && typeof anyOf === "function"
      ? anyOf([options.signal, timeoutSignal])
      : timeoutSignal;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      // GET and DELETE carry no body; POST and PUT send the assembled JSON body.
      body:
        method === "POST" || method === "PUT"
          ? JSON.stringify(body)
          : undefined,
      signal: combined,
      // Do not auto-follow redirects: a 3xx to another host would defeat the origin lock in
      // directCallUrl (SSRF-via-redirect). A 3xx surfaces here as a non-ok response and fails
      // closed below — we never chase it.
      redirect: "manual",
    });
  } catch (err) {
    // Log the error server-side; the model gets a generic message so the transport error never
    // leaks into the tool result. The URL is not logged: it can carry the call's arguments.
    console.error(
      `direct tool call ${toolLabel} transport error:`,
      err instanceof Error ? err.message : String(err),
    );
    throw new Error("direct tool call failed");
  }

  const bodyText = await response.text();
  if (!response.ok) {
    // The model gets neither the internal URL nor the raw body, and the log keeps neither: both
    // can carry the user's content. The model gets the status, plus the
    // `detail` field when the body is one of OUR error envelopes. (`redirect: "manual"` makes a
    // 3xx a non-ok response, so it lands here too, and it carries no `detail`.)
    console.error(
      `direct tool call ${toolLabel} returned ${describeFailedAnswer(response.status, bodyText)}`,
    );
    if (isExpiredSignatureResponse(response.status, bodyText)) {
      throw new RunCredentialExpiredError();
    }
    const detail = agentaErrorDetail(bodyText);
    throw new Error(
      detail === undefined
        ? `direct tool call failed: HTTP ${response.status}`
        : `direct tool call failed: HTTP ${response.status}: ${detail}`,
    );
  }
  return bodyText;
}
