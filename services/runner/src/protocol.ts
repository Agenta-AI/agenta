/**
 * The `/run` wire contract.
 *
 * The Python side mirrors these names in `sdks/python/agenta/sdk/agents/utils/wire.py`.
 * The contract is pinned by shared golden fixtures under
 * `sdks/python/oss/tests/pytest/unit/agents/golden/`; a change here that drifts from those
 * fixtures fails `test_wire_contract.py`. The runner drives one engine (`sandbox_agent.ts`),
 * which runs the harness selected by `harness` (Pi or Claude) over ACP.
 */

/** One piece of a message. `text` is all the playground sends today; the rest is plumbed. */
export interface ContentBlock {
  type:
    | "text"
    | "image"
    | "resource"
    | "attachment"
    | "tool_call"
    | "tool_result"
    | string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  attachmentId?: string;
  filename?: string;
  size?: number;
  // Tool-turn carriers, used for structured-message continuation (cross-turn HITL): a
  // resolved tool call replays as a `tool_call` block plus a `tool_result` block so the
  // model resumes from the result instead of re-asking. The `/messages` egress folds the
  // inbound UIMessage tool/approval parts into these (it must not drop them).
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  isError?: boolean;
}

export interface ChatMessage {
  role: string;
  /** A plain string, or ACP-style content blocks (text/image/resource/attachment). */
  content: string | ContentBlock[];
  /** Omitted uses content; null hides the message in normal chat. */
  display_content?: string | null;
}

export interface AttachmentRef {
  attachmentId: string;
  /**
   * Delivery never trusts wire display fields and re-reads them from the attachment API. Transcript
   * replay may render the record-sourced fields the runner previously persisted for a warm turn.
   */
  filename?: string;
  mediaType?: string;
  size?: number;
}

/**
 * W3C trace-context propagation threaded in from the Agenta service so the agent run joins the
 * caller's /invoke trace instead of starting its own. `traceparent` / `baggage` are the standard
 * W3C propagation headers, kept verbatim. This is per-call protocol CONTEXT (it changes every
 * turn) — distinct from the operator-owned `telemetry` config (where spans export, what is
 * captured) and from `runContext` (the run's own resource identity, bound into tool requests).
 * All fields optional; with none set the run is traced standalone (or not at all) using env config.
 */
export interface Propagation {
  traceparent?: string;
  baggage?: string;
}

export interface RequestContext {
  propagation?: Propagation;
}

/**
 * How this run's telemetry behaves: where spans are exported and what may be captured. This is
 * operator/policy-owned CONFIG, distinct from the per-call propagation `context` above.
 *
 *  - `capture.content.enabled` is the capture POLICY: default on; `false` strips message and tool
 *    content from the exported spans.
 *  - `exporters.otlp` is the OTLP destination: `endpoint` is the traces URL, and `headers` carries
 *    the exporter CREDENTIAL under the standard `authorization` header (kept verbatim), so the
 *    secret lives under the thing it authenticates rather than as a free-floating field.
 *
 * All fields optional; an absent endpoint/headers falls back to the runner's env config.
 */
export interface OtlpExporter {
  endpoint?: string;
  headers?: Record<string, string>;
}

export interface Telemetry {
  capture?: { content?: { enabled?: boolean } };
  exporters?: { otlp?: OtlpExporter };
}

/** The global permission policy modes. `allow_reads`: read-hinted tools run, everything else asks. */
export type PermissionMode = "allow" | "ask" | "deny" | "allow_reads";
/** A single tool's permission verdict vocabulary. */
export type ToolPermission = "allow" | "ask" | "deny";
/** An authored harness-builtin rule, Claude settings syntax (e.g. "Bash(rm:*)"). */
export interface PermissionRule {
  pattern: string;
  permission: ToolPermission;
}
export interface PermissionsConfig {
  default?: PermissionMode;
  rules?: PermissionRule[];
}

/**
 * A runnable tool the backend already resolved from the agent config.
 *
 * Two orthogonal axes:
 *  - `kind` (executor): how the runner fulfils a call. `callback` POSTs back through Agenta's
 *    /tools/call (gateway tools; the Composio key stays server-side); `code` runs `code` in a
 *    sandbox subprocess with `env` (resolved secrets, scoped to the subprocess); `client` is
 *    fulfilled by the browser across a turn boundary. Absent = `callback` (back-compat).
 *  - `render`: a generative-UI hint (see `RenderHint`).
 *
 * `callRef` is set for `callback` (gateway) tools (the slug the bridge sends back to
 * /tools/call); `call` is set for direct-call callback tools (reference / platform), which the
 * runner calls directly instead of routing through /tools/call. A callback spec carries `call`
 * XOR `callRef`. `runtime`/`code`/`env` for `code` tools. The Composio key and connection auth
 * stay server-side.
 */
export interface ResolvedToolSpec {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown> | null;
  /** Set for gateway `callback` tools (routes through /tools/call); absent for `code` / `client`, and absent when `call` is set. */
  callRef?: string;
  /**
   * Executor-private argument bindings for `callRef` tools. The runner fills each dotted argument
   * path from `runContext` after the permission verdict and before posting to `/tools/call`, so
   * the model cannot override the bound fields. Not advertised to the model.
   */
  contextBindings?: Record<string, string>;
  /** Optional per-tool execution budget for the `/tools/call` round-trip and child relay wait. */
  timeoutMs?: number;
  /**
   * Direct-call descriptor (direct-call tools, Phase 1). When set, the runner calls this Agenta
   * endpoint DIRECTLY (reusing the run's `toolCallback.authorization`) instead of routing through
   * `/tools/call`. `path` is an absolute path from the Agenta origin (the runner derives the
   * origin from `toolCallback.endpoint`, so a tool can never reach a non-Agenta host); `body` are
   * static server-fixed fields baked at resolve time; `context` maps a dotted body path to a
   * `"$ctx.<key>"` token the runner fills from the run context at dispatch; `args_into` is the
   * dotted path where the model's arguments are placed (absent = the body root). A spec carries
   * `call` XOR `callRef`. Plumbing only here: nothing emits or dispatches it yet.
   */
  call?: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    path: string;
    body?: Record<string, unknown>;
    context?: Record<string, string>;
    args_into?: string;
  };
  /**
   * Top-level argument names the model may write but the request must NOT carry. The runner
   * deletes them from the model's arguments before it builds either request (direct or gateway),
   * so the field reaches the human — the recorded call and the approval card keep it — and never
   * reaches the API. Today the list holds one name, `description`: the ephemeral per-call note the
   * agent writes to explain what it is doing (R12). Executor-private, like `contextBindings`: it
   * never goes to a harness child process.
   */
  ephemeralArgs?: string[];
  kind?: "callback" | "code" | "client";
  render?: RenderHint;
  /** MCP behavioral hint: true (read-only), false (mutating), absent (unknown). */
  readOnly?: boolean;
  /**
   * Layer-3 permission: `allow` runs with no prompt, `ask` raises a
   * human-in-the-loop request, `deny` never runs. Absent = fall back to the global
   * permission plan. The SDK derives a default from `readOnly` when the author set none.
   * For the three session writes it is `ask` unless the configured permission is `deny`; the
   * configured permission is then in `configuredPermission`.
   */
  permission?: ToolPermission;
  /**
   * Gate policy of the session writes (`start_session`, `send_session_message`,
   * `cancel_session`). The SDK gives those three the runner permission `ask` and keeps the
   * permission they had before that change here. The runner does not read it; it sends it to
   * `tools.agenta.resolve_gate` with the call (see `tools/gate-answer.ts`).
   */
  configuredPermission?: ToolPermission;
  /**
   * Gate policy of the session writes: the permission set on each Subagent entry that sets one,
   * keyed by the entry's slug. Sent to `tools.agenta.resolve_gate` with `configuredPermission`.
   */
  targetPermissions?: Record<string, ToolPermission>;
}

/** Where and how to route a tool call back through Agenta. */
export interface ToolCallbackContext {
  endpoint: string;
  authorization?: string;
}

/** One workflow entity inside `RunContext.workflow`: the platform's `{id, slug, version}`
 * reference shape (the API's `Reference`). `version` is meaningful only on the revision. */
export interface RunContextReference {
  id?: string;
  slug?: string;
  version?: string;
}

/**
 * The run's own context, delivered on `/run` and refreshed per turn (direct-call tools, Phase 3a;
 * see `projects/direct-call-tools/run-context.md`). The service computes it from the invocation's
 * own trace + workflow identity. It is consumed by tool context bindings: `call.context` on
 * direct-call specs and `contextBindings` on callRef specs. The runner fills bound request fields
 * from this blob at dispatch, server-side and hidden from the model. The model never reads run
 * context directly.
 *
 * `workflow` mirrors the platform's three workflow entities — the `artifact` (the workflow), the
 * `variant`, and the `revision` — so the run's identity reads the same way the rest of the platform
 * names a workflow; `is_draft` says whether the run targets a committed revision (`false`) or an
 * uncommitted playground draft (`true`). The service does not carry the conversation id here — it
 * rides the top-level `sessionId` field, and the runner augments its dispatch copy with the live id.
 *
 * The inner keys are deliberately snake_case (`workflow.variant.id`, `trace.trace_id`): they are
 * the binding NAMESPACE a `call.context` value (`"$ctx.<dotted.path>"`) addresses, so they match
 * those tokens exactly rather than the rest of the wire's camelCase. Every field is optional and
 * best-effort — the service fills what it holds and omits the rest.
 */
export interface RunContext {
  run?: {
    kind?: string;
  };
  /**
   * The run's owning project id, stamped by the service from its own request state (the OTel
   * baggage), never from the request body. The id textually arrives on the caller's baggage
   * header; it is trustworthy because the service's auth middleware denies any request whose
   * credential is not authorized for that project id, so a forged id cannot cross tenants
   * (that auth check backstops this field — do not weaken it). The runner prefers `project.id`
   * over the mount-derived project scope when keying its parked-session pool (`poolKeyFor`).
   */
  project?: {
    id?: string;
  };
  /**
   * The live session id, filled by the runner from its session environment for tool dispatch and
   * never filled by the service's `/run` request context.
   */
  session?: {
    id?: string;
  };
  /**
   * The tool call being dispatched, filled by the relay for each call (direct and callRef) and
   * by the gate answer, and never by the service. Its id stays the same when the same call is
   * relayed again (a resumed approval reuses it), so an endpoint or a handler can key a side
   * effect on it and answer a retry without repeating the effect.
   */
  tool?: {
    call_id?: string;
  };
  workflow?: {
    artifact?: RunContextReference;
    variant?: RunContextReference;
    revision?: RunContextReference;
    is_draft?: boolean;
  };
  trace?: {
    trace_id?: string;
    span_id?: string;
  };
}

/**
 * One bundled file laid beside SKILL.md by relative `path`. `content` is inline UTF-8 text;
 * `executable` requests a `chmod +x` that the runner honors only when the skill's
 * `allowExecutableFiles` is set AND the sandbox/harness policy allows execution (default deny).
 * `content` is untrusted author code.
 */
export interface WireSkillFile {
  path: string;
  content: string;
  executable?: boolean;
}

/**
 * A resolved inline skill package. By the time a skill reaches the runner every reference has
 * been inlined server-side (via `@ag.embed`), so there is one shape: the SKILL.md frontmatter
 * fields (`name`/`description`), the Markdown `body`, and optional bundled `files`. The runner
 * materializes this into a skill dir at run time (see `engines/skills.ts`). There is no
 * name-against-a-bundled-root resolution anymore.
 */
export interface WireSkill {
  name: string;
  description: string;
  body: string;
  files?: WireSkillFile[];
  /** Pi/Claude: hide from the prompt, invoke only via `/skill:name`. */
  disableModelInvocation?: boolean;
  /** Gate the `chmod +x` of executable bundled files (default deny; policy must also allow). */
  allowExecutableFiles?: boolean;
}

export interface McpToolPolicy {
  mode: "all" | "include";
  names?: string[];
}

/**
 * One secret HTTP header an MCP server needs, e.g. `Authorization: Bearer <token>`.
 *
 * The three fields answer three separate questions, and keeping them separate is what makes a
 * credential substitutable on a remote sandbox:
 *
 * - `binding` says WHERE the value goes. Today the only answer for MCP is `header`, because the
 *   only MCP transport we accept is HTTP and a remote server reads its credential from a header.
 *   A future stdio MCP server would need `{ kind: "environment", name }` instead, which is why
 *   this is an object with a `kind` rather than a bare header name.
 * - `value` is the secret itself.
 * - `usage` says WHO reads the value, which decides whether we can hide it. See the note on
 *   `ModelCredential.usage` below for the full reasoning; `opaque_http` means the value is only
 *   ever read by the remote server on the other end of an HTTPS request, so the sandbox never
 *   needs to see it and Daytona can substitute it into the outbound request.
 *
 * MCP has only `opaque_http` today because every MCP server we support is remote and HTTPS. When
 * OAuth lands, the token is still an `opaque_http` header credential; what changes is who mints
 * it and how often, which is a resolver concern upstream of this wire, not a new `usage`. A
 * gateway MCP server is the same shape too: it is an HTTP MCP server whose URL happens to be
 * ours. Neither needs a new field here.
 */
export interface McpCredential {
  binding: { kind: "header"; name: string };
  value: string;
  usage: "opaque_http";
}

/**
 * A user-declared HTTP MCP server attached to the run. Public HTTP headers and secret HTTP
 * header credentials remain separate by protocol role: `headers` carries non-secret values
 * only, and every secret header rides a typed `McpCredential` so the runner can materialize
 * it (plaintext locally; a Daytona Secret placeholder on a remote sandbox).
 */
export interface McpServerConfig {
  name: string;
  connection: {
    type: "http";
    url: string;
    /** Resolved per-run PUBLIC headers. Secret headers ride `credentials`. */
    headers?: Record<string, string>;
    /** Typed secret header bindings. Values must never be logged. */
    credentials?: McpCredential[];
  };
  policy: {
    tools: McpToolPolicy;
    /** The whole-server decision. The fallback once `toolPermissions` has no entry of its own. */
    permission?: ToolPermission;
    /**
     * Per-tool decisions, keyed by the name the SERVER advertises (`echo`) — never a
     * harness-rendered name (`mcp__acme__echo`), which differs per harness and, on Pi, is lossy.
     * Present only when the author opted into per-tool policy.
     */
    toolPermissions?: Record<string, ToolPermission>;
    /**
     * What an advertised tool with no entry in `toolPermissions` gets. Present exactly when
     * `toolPermissions` is, and authoritative for this server when present: the run's own default
     * permission is not consulted for a server whose author wrote a per-tool table.
     */
    newToolPermission?: ToolPermission;
  };
}

/** What a run may do with an attached drive. */
export type DriveAccess = "read" | "read-write";

/** One entry of the agent's `drives` list: a drive of the project, named by its slug. */
export interface AgentDrive {
  slug: string;
  access: DriveAccess;
}

/**
 * The sandbox security boundary an agent runs inside (Layer 2). `network` is the outbound
 * egress policy (`on` = allow all, `off` = block all, `allowlist` = only `network.allowlist`
 * CIDR ranges); `filesystem` is declared but not enforced yet; `enforcement` is `strict`
 * (fail when the boundary cannot be applied) or `best_effort`. The network policy IS enforced
 * on Daytona (`provider.ts` `daytonaNetworkFields`); on the local sidecar it cannot be a hard
 * guarantee, so a restricted-network run there is rejected under `strict` (`run-plan.ts`).
 * `filesystem` is declared-only on every provider.
 */
export interface SandboxPermission {
  network?: {
    mode?: "on" | "off" | "allowlist";
    /** CIDR ranges; honored when `mode === "allowlist"`. */
    allowlist?: string[];
  };
  /** Declared, NOT enforced today. */
  filesystem?: "on" | "readonly" | "off";
  /** Omitted defaults to `strict` (matches the wire schema); only `best_effort` opts out. */
  enforcement?: "strict" | "best_effort";
}

/**
 * What a harness can do, probed from the runtime (sandbox-agent `AgentCapabilities`). The runner
 * branches on these flags instead of the harness name, and returns them in the result.
 */
export interface HarnessCapabilities {
  textMessages?: boolean;
  images?: boolean;
  fileAttachments?: boolean;
  mcpTools?: boolean;
  toolCalls?: boolean;
  reasoning?: boolean;
  planMode?: boolean;
  permissions?: boolean;
  usage?: boolean;
  streamingDeltas?: boolean;
  sessionLifecycle?: boolean;
}

/**
 * One structured run event. Mirrors the ACP `session/update` variants we surface.
 *
 * Two text families coexist. The coalesced `message` / `thought` events carry the whole
 * block and are what the one-shot `/run` result log holds (the non-streaming path has no
 * per-token granularity to recover). The `*_start` / `*_delta` / `*_end` lifecycle events
 * are emitted live on the streaming path; a consumer that sees the delta family for a block
 * never also sees a coalesced `message` for it (see `createSandboxAgentOtel.finish`).
 */
/**
 * A generative-UI hint stamped onto a tool's events so the frontend can render it. The
 * tool-definition plan adds the matching `render?` field to `ResolvedToolSpec`; the runner
 * copies it onto `tool_call` / `tool_result` so the egress can project it without a spec
 * lookup. `component` is a prebuilt client component (no code execution); `source` ships
 * code rendered in a sandbox; `spec` is a declarative UI tree (data, not code).
 */
export type RenderHint =
  | { kind: "component"; component: string }
  | { kind: "source"; runtime: "react" | "html"; source: string | string[] }
  | { kind: "spec"; schema: string }
  // `connect` requests the built-in connect widget: a `client` tool (e.g. `request_connection`)
  // stamps it so the frontend renders the OAuth/API-key connect dialog when the tool pauses. No
  // payload — the widget is fully described by the paused call's tool name + input. `wire.py` does
  // not pin RenderHint (render rides as an opaque dict), so this member is TS-only.
  | { kind: "connect" }
  // `elicitation` requests the built-in schema-driven form (interaction kinds M1): the `request_input`
  // client tool stamps it so the frontend renders a form from the paused call's `requestedSchema`. Like
  // `connect`, it carries no payload here and is TS-only (the render rides through as an opaque dict).
  | { kind: "elicitation" };

export type AgentEvent =
  | {
      type: "message";
      text: string;
      attachments?: AttachmentRef[];
      display_content?: string | null;
    }
  | { type: "thought"; text: string }
  | { type: "message_start"; id: string }
  | { type: "message_delta"; id: string; delta: string }
  | { type: "message_end"; id: string }
  | { type: "thought_start"; id: string }
  | { type: "thought_delta"; id: string; delta: string }
  | { type: "thought_end"; id: string }
  | {
      type: "tool_call";
      id?: string;
      name?: string;
      input?: unknown;
      render?: RenderHint;
    }
  | {
      type: "tool_result";
      id?: string;
      output?: string;
      /** Structured output (object), used for generative UI; `output` stays the text form. */
      data?: unknown;
      isError?: boolean;
      /**
       * The result is a USER/POLICY DENIAL of a gated call, not a genuine tool failure. A denied
       * call still rides `isError: true` (the harness closes it as a failed tool call), so this
       * structural marker is the only reliable way for the egress to project `tool-output-denied`
       * (a decline) instead of `tool-output-error` (a breakage). Set by the runner at the deny
       * mapping, never inferred from the error text.
       */
      denied?: boolean;
      render?: RenderHint;
    }
  // A human-in-the-loop request the harness raised (ACP reverse-RPC). The kind is our own
  // interactions vocabulary; each adapter maps it to its wire (the Vercel egress projects
  // user_approval -> `tool-approval-request`, user_input -> an input/data part). The reply
  // returns cross-turn in the next `/messages` message history, matched by `id`.
  | {
      type: "interaction_request";
      id: string;
      kind: "user_approval" | "user_input" | "client_tool";
      payload?: unknown;
    }
  // The durable answer half of an interaction_request, emitted when the runner forwards the
  // human decision to the harness. Its id matches the request so hydration can overlay the answer.
  | {
      type: "interaction_response";
      id: string;
      kind: "user_approval";
      payload?: unknown;
    }
  // One-way generative-UI payloads (not tied to a tool result). `data` -> Vercel `data-<name>`,
  // `file` -> Vercel `file`.
  | { type: "data"; name: string; data: unknown; transient?: boolean }
  | { type: "file"; url: string; mediaType: string }
  | {
      type: "attachment_delivery";
      attachmentId: string;
      outcome: "native" | "workspace_only" | "failed";
      /** Stable string code, never a display string. */
      reasonCode: string;
      workingPath?: string;
    }
  // A configured MCP server that did NOT join this run. Non-fatal by construction: the turn goes
  // on without that server's tools, and this event is the only thing that says so. Emitted once
  // per failed server per turn; a server that connected emits nothing, so the stream stays quiet
  // on the healthy path. See `engines/sandbox_agent/mcp-handshake.ts`.
  | {
      type: "mcp_server_failed";
      serverName: string;
      /** Stable string code, never a display string. See `McpHandshakeReasonCode`. */
      reasonCode: string;
      /** The handshake's HTTP status, when the server answered at all. */
      status?: number;
      message: string;
      /**
       * The gateway's own refusal, when the handshake body carried one. A disconnected MCP
       * connection refuses the handshake itself, so this is where `requirement.connect` — the
       * endpoint that reconnects it — reaches a caller (OR85). Absent for any other failure.
       */
      detail?: AgentErrorDetail;
    }
  | {
      type: "usage";
      input?: number;
      output?: number;
      total?: number;
      cost?: number;
    }
  /**
   * This turn's ADMITTED execution id, emitted once at the start of a session-owned run.
   *
   * The runner mints the turn id per execution (`resolveTurnId`), so before this the browser had
   * no way to learn it: the client's `start` frame is built and sent before the runner replies at
   * all. Without the id no first-party client can name the execution it means to act on, which is
   * why `expected_execution_id` on the public Cancel has never had a caller that could fill it.
   *
   * Emitted LIVE only, never through the persisting emitter: it is transport correlation, not
   * conversation, and it must not become a record in the session's history.
   */
  | { type: "turn"; turnId: string }
  | {
      type: "error";
      message: string;
      /**
       * Stable string code, never a display string: the class of failure, so a client can render a
       * purposeful state (add-your-own-key, retry) instead of parsing `message`. Optional and
       * defaulted by the consumer, so an older runner that omits it stays readable.
       * Values: see `RunErrorCode` in engines/sandbox_agent/errors.ts.
       */
      code?: string;
      /**
       * The GATEWAY's own typed refusal, recovered from the harness's error text, when this
       * failure was one. A different vocabulary from `code` above and a different question:
       * `code` says what class of run failure this is, `detail.code` says what the gateway
       * refused and what to do about it. Present only when the text still carried it — see
       * `parseGatewayErrorDetail`. The terminal `AgentRunResult.errorDetail` is the same shape.
       */
      detail?: AgentErrorDetail;
    }
  // `traceId` is the run's observability trace id, stamped on the turn's terminal event so a
  // persisted transcript can link a replayed turn back to its trace (latency, full-trace view).
  // Live streams carry it via `messageMetadata`; this is the durable-replay channel.
  | { type: "done"; stopReason?: string; traceId?: string };

/** A live event sink the engines call as each event is built. */
export type EmitEvent = (event: AgentEvent) => void;

/** Run token/cost totals, rolled up onto the caller's workflow span. */
export interface AgentUsage {
  input: number;
  output: number;
  total: number;
  /**
   * INVARIANT: absent means the cost is UNKNOWN (the harness reported none); a present `0` is a
   * measured zero — a free model or a fully cached turn. Consumers read presence as evidence of
   * a measurement, so a producer must never substitute a zero for an absence: doing so records
   * an unpriced run as a free one, which every downstream aggregate then believes.
   */
  cost?: number;
}

/**
 * Token counts of a turn, as the tracer stamps them on its model span. Input is EXCLUSIVE of
 * cache: reads and writes are separate counts. Runner-internal, never on the wire.
 */
export interface ModelTokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * WHERE a model credential has to land for the harness to pick it up.
 *
 * `environment` is the only kind today, and it is not a placeholder for a missing case: every
 * agent harness we run (Pi, Claude, Codex) reads its provider key from an environment variable,
 * because that is the convention their underlying SDKs use. A `header` kind would be the natural
 * addition if we ever call a provider over raw HTTP ourselves instead of handing the key to a
 * harness, which is exactly what MCP does (see `McpCredential`). Modeling this as an object with
 * a `kind` rather than a bare variable name is what lets the two consumers share one shape.
 */
export interface ModelCredentialBinding {
  kind: "environment";
  name: string;
}

/** A resolved custom credential whose plaintext is required by code inside the sandbox. */
export interface SandboxCredential {
  binding: ModelCredentialBinding;
  value: string;
}

/**
 * One secret the model provider needs, plus enough information to decide whether the sandbox is
 * allowed to see it.
 *
 * `usage` is the field that decides that, and it has exactly two answers because there are
 * exactly two ways a provider credential gets consumed:
 *
 * - `opaque_http` — the value is a bearer token that only the provider's own server reads, over
 *   HTTPS, at a host we know in advance. Nothing inside the sandbox ever needs the real string.
 *   On Daytona we therefore replace it with a `dtn_secret_<id>` placeholder and let Daytona's
 *   egress proxy substitute the real value into the outbound request, so a compromised agent
 *   that dumps its own environment gets a useless placeholder. `OPENAI_API_KEY` and
 *   `ANTHROPIC_API_KEY` are the common cases.
 * - `local_use` — the value is consumed by a provider SDK running INSIDE the sandbox, which
 *   signs the request locally rather than sending the secret. AWS SigV4 is the reason this
 *   exists: `AWS_SECRET_ACCESS_KEY` never travels on the wire, boto derives a signature from it
 *   on the spot, so an outbound-substitution trick cannot work and the sandbox must hold the
 *   real value. We accept that and keep the list of names that may claim `local_use` short and
 *   explicit (`daytona-secret-plan.ts`), so nobody can smuggle an opaque provider key through
 *   this door and quietly lose the hiding.
 *
 * The split is deliberately about the CONSUMER, not the provider name: it is the only property
 * that determines whether hiding is even possible, and it stays correct when a new provider
 * arrives.
 */
export interface ModelCredential {
  binding: ModelCredentialBinding;
  value: string;
  usage: "opaque_http" | "local_use";
}

/**
 * OUR credentials for the gateway, bound to the header that carries them.
 *
 * Deliberately NOT a `ModelCredential` with a widened binding. A `ModelCredential` is a
 * provider's secret and authenticates the gateway to that provider; this authenticates the
 * caller as us, into the gateway. A header-bound value also has no environment variable to
 * materialize into, so folding it into the credential union would produce a value that
 * validates, crosses the wire, and then vanishes at `materializeModelEnvironment`.
 */
export interface GatewayCredentials {
  header: string;
  value: string;
}

/**
 * Everything the runner needs to reach the model, grouped under the consumer that owns it.
 *
 * The organization mirrors `ResolvedConnection` in the Python SDK
 * (`sdks/python/agenta/sdk/agents/connections/models.py`), which is the authority: the resolver
 * builds it from the vault, validates it there, and serializes it onto this wire. The runner
 * re-validates rather than trusting it, but it does not invent fields. Grouping matters because
 * the run has more than one credential consumer: the model owns this object, each MCP server
 * owns its own `connection.credentials`. Before this grouping, every consumer's keys were mixed
 * into one flat `secrets` map and the runner could not tell whose key was whose, which is
 * precisely what made hiding them impossible.
 *
 * The fields:
 *
 * - `provider` is the credential-ownership family (`openai`, `anthropic`, `bedrock`, ...). It
 *   says who issued the key, not which model runs.
 * - `deployment` is HOW that provider is reached: `direct` (the provider's own API), `custom`
 *   (an OpenAI-compatible third party such as OpenRouter or a self-hosted gateway), or `bedrock`
 *   / `vertex` (a cloud reseller with its own auth scheme).
 * - `endpoint` is the route, and it is general, not OpenAI-specific. `baseUrl` is the
 *   provider's API base, the prefix a client puts before an operation path, so its shape is the
 *   provider's own (`https://api.openai.com/v1`, `https://api.anthropic.com`,
 *   `https://generativelanguage.googleapis.com/v1beta`); the runner hands it to the harness as
 *   written. `apiVersion` is what Azure needs; `region` is what AWS
 *   and Vertex need; `headers` carries non-secret routing headers some gateways require. A
 *   given deployment fills in the subset that applies to it and leaves the rest unset. AWS and
 *   the other cloud resellers are covered by exactly this: `deployment: "bedrock"` plus
 *   `endpoint.region`, with their access keys arriving as `local_use` credentials because the
 *   AWS SDK signs locally.
 * - `credentialMode` says where the credential comes from at all: `env` (we resolved one and it
 *   is in `credentials`), `runtime_provided` (the harness authenticates with its own login, e.g.
 *   a Claude or Codex subscription, and we inject nothing), or `none`.
 * - `environment` is non-secret configuration that still has to reach the process as environment
 *   variables, such as `AWS_REGION`. It is a separate field from `credentials` so that nothing
 *   secret can hide in a map we treat as public; the runner enforces a short allowlist of names
 *   that may appear here.
 * - `credentials` are the secrets, each one typed as above.
 */
/**
 * The harness login a hosted subscription connection delivers, in Pi's own `auth.json` credential
 * shape (`@earendil-works/pi-ai`, `utils/oauth/types.ts`). `expires` is absolute epoch
 * milliseconds, which is what every comparison in this runner and in Pi reads.
 *
 * It is a CREDENTIAL. It never enters a log line, an error message, a trace, or a status body.
 */
export interface SubscriptionLogin {
  type: string;
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
  [key: string]: unknown;
}

/**
 * A hosted subscription connection delivered with the run, instead of an API key.
 *
 * `credentialMode` stays `runtime_provided` for these runs — the harness still authenticates from
 * its own login file rather than an environment key — but the login no longer comes from an
 * operator mount on the runner box. The API sends it here, the runner materializes it into a
 * per-connection agent dir before the harness starts, and pushes a refreshed one back.
 *
 * The two counters are different questions and only one of them is identity:
 *
 * - `generation` changes when the USER signs in again, which invalidates every session built on
 *   the old login. It is a session-fingerprint input.
 * - `version` changes on every stored login change, a background refresh included. It is NOT a
 *   fingerprint input, so a refresh keeps warm sessions warm. It is the version a push-back and a
 *   failure report quote back to the API, so the API can answer whether this run used a stale one.
 */
export interface ModelConnectionSubscription {
  /** The vault secret row's id. Also the per-connection agent-dir name; a path segment only. */
  id: string;
  slug: string;
  /** The product family, e.g. `chatgpt`. */
  provider: string;
  version: number;
  generation: number;
  login: SubscriptionLogin;
  /**
   * Set by this runner, never sent: whose login it is. An organization login (it arrived as
   * `organizationSubscription`) pushes its refreshes to the organization's row.
   */
  owner?: "project" | "organization";
}

export interface ModelConnection {
  provider: string;
  deployment: string;
  endpoint?: {
    baseUrl?: string;
    apiVersion?: string;
    region?: string;
    headers?: Record<string, string>;
  };
  credentialMode: "env" | "runtime_provided" | "none";
  environment?: Record<string, string>;
  credentials: ModelCredential[];
  /**
   * Present only for a hosted subscription run. Its presence is what separates the two
   * `runtime_provided` shapes: WITH it the login rides the request and the run is allowed on
   * Daytona; WITHOUT it the run reads the operator's own mount and stays local, unchanged.
   */
  subscription?: ModelConnectionSubscription;
  /**
   * An organization subscription login the agent named (M5). The same shape as `subscription`,
   * in its own field so a runner older than M5 never reads it. It runs like a project login on
   * every engine; its refreshes go to the organization's row.
   */
  organizationSubscription?: ModelConnectionSubscription;
  /** Our own credentials for the gateway. Independent of `credentialMode`, which describes the
   * provider's secret. Omitted when the model is not reached through a gateway. */
  gatewayCredentials?: GatewayCredentials;
  /**
   * True when the route serves the user's own custom-provider record, false when it serves a
   * provider key. The SDK resolver knows the record kind and states it; omitted by older SDKs,
   * in which case only a `custom` deployment counts (`servedByCustomConnection`).
   */
  customConnection?: boolean;
  /**
   * The protocol the gateway route also serves natively, which a runner that knows it speaks
   * instead of the one `provider` implies: "gemini" on the built-in Gemini route (Google's
   * native `streamGenerateContent`, `docs/design/gemini-native-door`). `endpoint.baseUrl` is
   * still the OpenAI-compatible route; omitted by older SDKs and APIs.
   */
  protocol?: string;
}

/**
 * One compiled tool decision inside `gatewayPolicy`.
 *
 * `readOnly` is TRI-STATE and `null` is a real value: `true` is a read, `false` is a write,
 * and `null` means the provider catalog carries no hint. It is `boolean | null`, never
 * `boolean | undefined` — the Python producer emits the key with a null value rather than
 * dropping it, so a missing key and a null value must not come to mean different things.
 */
export interface GatewayToolPolicy {
  permission: "allow" | "ask" | "deny";
  readOnly: boolean | null;
}

/** One configured integration inside `gatewayPolicy`: its routing plus its tool table. */
export interface GatewayIntegrationPolicy {
  /**
   * The entry's integration. Present on an account entry, whose key is `<integration>:<account>`;
   * absent otherwise, and then the key is the integration. Never split the key.
   */
  integration?: string | null;
  /** The author's name for this entry, present only when the entry has `account`. */
  account?: string | null;
  provider: string;
  /** Absent (null on the wire) for a "user" integration. */
  connection?: string | null;
  /** "user": the run person's own connection, named by the run's credential. */
  accountSource?: "user" | null;
  toolkitVersion: string;
  tools: Record<string, GatewayToolPolicy>;
}

/** The private compiled gateway policy, keyed by integration or `<integration>:<account>`. */
export interface GatewayPolicy {
  integrations: Record<string, GatewayIntegrationPolicy>;
}

export interface AgentRunRequest {
  /**
   * Harness id: "pi_core" | "claude" | "codex". `pi_core` drives the ACP agent "pi";
   * "pi_agenta" (a removed 2026 experiment) is still read as `pi_core` so an old
   * stored request replays. "claude" drives
   * the ACP agent "claude". Selected by the request; there is no engine selector.
   */
  harness?: string;
  /**
   * Sandbox: "local" | "daytona" | "inprocess". `daytona` and `inprocess` are one choice that the
   * runner routes by harness at its ingress (`sandbox-routing.ts`).
   */
  sandbox?: string;
  /** External conversation id. The cold runtime still receives history in `messages`. */
  sessionId?: string;
  /** AGENTS.md text injected as the agent's instructions. */
  agentsMd?: string;
  /**
   * Pi only: replace Pi's built-in base system prompt outright (Pi's `systemPrompt` /
   * `SYSTEM.md`). AGENTS.md is still appended after it, so this changes Pi's persona, not
   * the project context. Leave unset to keep Pi's default coding-assistant prompt.
   */
  systemPrompt?: string;
  /**
   * Pi only: append to the base system prompt without replacing it (Pi's
   * `appendSystemPrompt` / `APPEND_SYSTEM.md`). Use this to add framing on top of Pi's
   * default prompt rather than rewrite it.
   */
  appendSystemPrompt?: string;
  /** Model id ("gpt-5.5") or "provider/id" ("openai-codex/gpt-5.5"). */
  model?: string;
  /** Resolved model input modalities. Omitted when the resolver cannot determine them. */
  modelCapabilities?: { inputModalities?: string[] };
  /**
   * Codex only: ACP session mode override ("agent" | "read-only" | "agent-full-access"). Absent
   * means the Codex default (agent-full-access). Ignored by non-Codex harnesses.
   */
  harnessMode?: string;
  /**
   * Which connection the author CHOSE, named portably (a slug, never a database id). Non-secret.
   *
   * Distinct from `modelConnection`, which is what that choice resolved to: the route and the
   * credential values. This field carries only the intent (`mode`) and the identity (`slug`).
   *
   * It is load-bearing, not informational. A named Agenta connection on a custom
   * OpenAI-compatible Pi run is registered in Pi's own models.json under a provider named after
   * this slug (`pi-model-config.ts` gates on `mode === "agenta"` and reads `slug`). Without it
   * those runs fall back to the generic provider-override path and route differently, which is
   * a silent behavior change rather than a failure. The SDK emits it from
   * `HarnessAgentTemplate.wire_connection_ref()` and the schema declares it on
   * `WireRunRequest`; both are pinned by tests, so do not read this field as optional in
   * practice for a named connection.
   *
   * Omitted for the project default (`agenta` with no slug), which carries no information
   * beyond the model itself.
   */
  connection?: { mode: string; slug?: string };
  /** Resolved model routing and credential bindings, grouped under their consumer. */
  modelConnection?: ModelConnection;
  /** Resolved custom credentials delivered as readable sandbox environment variables. */
  sandboxCredentials?: SandboxCredential[];
  /** The conversation so far; the runner picks the latest turn and replays the rest. */
  messages?: ChatMessage[];
  /** Deprecated: accepted and ignored. Pi activates every built-in tool on every run. */
  tools?: string[];
  /**
   * Resolved inline skill packages. Each rode the wire as concrete content (references
   * inlined server-side via `@ag.embed`); the runner materializes each into a skill dir and
   * loads it into Pi's resource loader, so it appears in the system prompt (Pi only renders
   * skills when the `read` tool is enabled).
   */
  skills?: WireSkill[];
  /** Resolved runnable tools (WP-7). */
  customTools?: ResolvedToolSpec[];
  /** User-declared MCP servers, resolved (secret env injected). Omitted when there are none. */
  mcpServers?: McpServerConfig[];
  /** Where customTools route their calls back to. Required when customTools is set. */
  toolCallback?: ToolCallbackContext;
  /** Authored permission plan assembled by the SDK (`runner.permissions.*` in the agent config). */
  permissions?: PermissionsConfig;
  /**
   * The private compiled policy for the agent's gateway connections. The SDK compiled it from
   * each saved `gateway_connection` entry and the agent-wide permission mode, so `inherit`
   * never appears here. Omitted when the agent configures no connection.
   *
   * Private on purpose: it never reaches the harness, the sandbox, a tool name, or a
   * `callRef`. The two derived tools (`gateway.search` / `gateway.run`) both read this one
   * table, which is why it is top level rather than attached to a tool spec — the runner
   * filters search results before it knows which tool the model will run.
   *
   * Declared here ahead of the enforcement that reads it; nothing in the runner consumes it
   * yet.
   */
  gatewayPolicy?: GatewayPolicy;
  /**
   * SDK-owned platform instructions. The runner chooses the existing delivery surface by harness:
   * Pi's append-system prompt, or the rendered instructions file for Claude and Codex.
   *
   * Deliberately outside `configFingerprint` and the desired-state facets, preserving the warm
   * behavior of the field it replaces: the text is fixed when an environment is built and the
   * next ordinary build picks up changes without evicting a warm session solely for generated
   * guidance.
   */
  platformInstructions?: string;
  /** SDK-rendered context for this turn, added to the harness prompt after history selection.
   * Refreshed on warm continuations and excluded from environment identity and desired state.
   */
  turnContext?: string;
  /**
   * Compatibility input for SDKs deployed before `platformInstructions`. The new scalar field
   * wins when both are present so generated guidance is never delivered twice.
   */
  gatewayGuidance?: {
    text: string;
    carrier: "appendSystemPrompt" | "agentsMd";
  };
  /**
   * The declared sandbox security boundary (Layer 2). Omitted when unset. The network policy is
   * enforced on Daytona; on the local sidecar a restricted-network run is rejected under
   * `strict` (it cannot be a hard guarantee there). `filesystem` is declared-only.
   */
  sandboxPermission?: SandboxPermission;
  /**
   * The agent's configured drives, each at `drives/<slug>/`. Absent for a legacy configuration
   * or from an older agent service: the runner then mounts the agent drive found by
   * `runContext.workflow.artifact.id`, linked at `agent-files`.
   */
  drives?: AgentDrive[];
  /** The slug of the drive in `drives` linked at `agent-files`; null or absent for none. */
  homeDrive?: string | null;
  /** Whether the session folder is a durable drive. Absent means true. */
  hasSessionDrive?: boolean;
  /**
   * Generic harness-rendered files to drop in the session cwd before the session starts. Each
   * entry is `{ path (relative to cwd), content (UTF-8 file text) }`. Produced by the Python
   * harness adapters: a harness translates its own `harness_options` slice into a config file in
   * Python (e.g. the claude adapter renders `.claude/settings.json` from its permissions slice),
   * so the runner stays a dumb writer with no harness knowledge. Omitted when no files were
   * rendered. This scales to many harnesses: a new harness emits its files here instead of a
   * first-party wire field plus runner-side translation.
   */
  harnessFiles?: Array<{ path: string; content: string }>;
  /**
   * W3C trace-context propagation: nests the run under the caller's /invoke span so the agent's
   * work joins the same trace (see `service-and-runner-trace-export.md`). Per-call context; the
   * run's own resource identity rides `runContext`, and the exporter config rides `telemetry`.
   */
  context?: RequestContext;
  /**
   * Telemetry config: where this run's spans export (`exporters.otlp`) and the content-capture
   * policy (`capture.content.enabled`). Operator/policy-owned; falls back to the runner's env.
   */
  telemetry?: Telemetry;
  /**
   * The run's own context (trace + variant identity), refreshed per turn (direct-call tools,
   * Phase 3a). Consumed only by a tool's `call.context` binding at dispatch — the runner fills the
   * bound request fields from this blob server-side, hidden from the model (see `RunContext` and
   * `tools/direct.ts` `assembleBody`). Omitted when the run has no own identity to bind.
   */
  runContext?: RunContext;
  /**
   * The turn's coordination plane id (one execution of the agent loop). Set on session-owned
   * detached runs so the runner can prove alive-lock ownership on heartbeat. Absent for
   * non-session runs. A session sees a sequence of turnIds (send/steer each start a new one).
   */
  turnId?: string;
  /**
   * The id of the session turn (the `session_turns` row) that this execution belongs to. Set on
   * an approval resume, where `turnId` is the new execution's id. Absent on a fresh turn, where
   * the session turn is `turnId`. Written as `ag.turn.id` on every span of the run.
   */
  sessionTurnId?: string;
  /** True only when the shared event route, rather than this HTTP response, owns delivery. */
  detached?: boolean;
  /**
   * The Agenta project id for this run. Set alongside `turnId` on session-owned runs so
   * the runner can include it in heartbeat and record-ingest calls. Absent otherwise.
   */
  projectId?: string;
  /**
   * Stable id of the durable continuation command that admitted this request. Repeated delivery
   * carries the same id; the runner starts at most one execution for it. Omitted for ordinary runs.
   */
  controlCommandId?: string;
  /**
   * The post-hydration config this turn runs, produced by the SDK (`agents/utils/wire.py`) and
   * OPAQUE here: the runner never reads inside it and never derives behavior from it. It is
   * echoed verbatim onto the `data.parameters` of every interaction row this turn writes, so a
   * client that answers the gate without being able to reproduce the config (mobile, the M2
   * dispatcher) can replay the exact turn instead of hydrating the referenced variant's HEAD.
   *
   * Deliberately NOT part of `configFingerprint` (`session-identity.ts`): it is a projection of
   * fields already in the fingerprint, so hashing it would let a cosmetic config-serialization
   * change evict warm sessions. Session runs only; absent otherwise.
   */
  effectiveParameters?: Record<string, unknown>;
  /**
   * The session's `session_streams` row id, captured for free from the alive-watchdog's
   * heartbeat response (`sessions/alive.ts`) and threaded here before the engine runs. Present
   * only for session-owned streaming runs; consumed at the turn-append write site
   * (`engines/sandbox_agent.ts`) as `session_turns.stream_id`.
   */
  streamId?: string;
}

/**
 * The platform's agent-actionable error envelope (api/AGENTS.md "Domain-level exceptions"),
 * carried onto the wire when a run's failure IS one — today, a gateway data-plane refusal
 * (`model_not_allowed` / `endpoint_inactive` / `ceiling_exceeded` and siblings) relayed back
 * through a harness's own error text. `code` is the stable lower-snake-case cause; `retryable`
 * is about replaying the SAME request, never true for a policy/config refusal; `details` carries
 * every error-specific field (never new top-level fields, matching the platform convention).
 */
export interface AgentErrorDetail {
  code: string;
  message: string;
  retryable: boolean;
  next_step?: string;
  details?: Record<string, unknown>;
}

export interface AgentRunResult {
  ok: boolean;
  /** Final assistant text (what the playground renders). */
  output?: string;
  /** Structured assistant messages for the turn. */
  messages?: ChatMessage[];
  /** Structured event log for the turn. */
  events?: AgentEvent[];
  /** Run token/cost totals, for roll-up onto the caller's workflow span. */
  usage?: AgentUsage;
  /** Why the turn ended (harness-reported when available). */
  stopReason?: string;
  /**
   * Only on `stopReason: "cancelled"`. True when the harness was told to stop AND confirmed it
   * stopped inside the settle budget, which is what lets the sandbox be parked warm instead of
   * deleted. Absent or false means the harness never confirmed, so the environment is destroyed.
   */
  cancelSettled?: boolean;
  /** What the harness was probed to support this run. */
  capabilities?: HarnessCapabilities;
  sessionId?: string;
  model?: string;
  /** Trace id of the run (the caller's trace when a traceparent was passed). */
  traceId?: string;
  /**
   * The sandbox provider the run executed on, after harness routing (`sandbox-routing.ts`). It
   * can differ from the requested `sandbox`: Pi chosen on `daytona` runs `inprocess`.
   */
  sandbox?: string;
  /** Human-facing summary; unchanged shape. Every failure keeps this even when `errorDetail` is
   * also present, so a caller reading only this field never regresses. */
  error?: string;
  /**
   * The same failure, structured, when the runner could recover a gateway refusal's cause from
   * the harness's own error text (best-effort: absent when it could not — see
   * `parseGatewayErrorDetail` in `gateway-error.ts`). Never present without `error`.
   */
  errorDetail?: AgentErrorDetail;
  /**
   * Set only when the turn was ended by the TTFB run-limit on a FRESH prompt, which means it
   * produced no token, no tool call and no side effect before it was cut. Nothing ran, so the
   * dispatch may re-prompt it once (`runAgent` in `server.ts`); the flag is cleared before the
   * result leaves the runner, so no caller can loop on it. Never set for a resume or a
   * continuation, where earlier work exists that a replay could repeat.
   */
  stalledBeforeFirstResponse?: boolean;
}

/**
 * One line of the NDJSON stream the runner writes when a caller asks for live delivery
 * (HTTP `Accept: application/x-ndjson`, or the CLI `--stream` flag). Every `event` record
 * flushes the moment its `AgentEvent` is built; the run ends with exactly one `result`
 * record carrying the same `AgentRunResult` the one-shot path returns (so the Python side
 * parses it with the same `result_from_wire`). On the streaming path the terminal result's
 * `events` is empty — the events were already delivered live.
 */
export type StreamRecord =
  | { kind: "event"; event: AgentEvent }
  | { kind: "result"; result: AgentRunResult };

/** Flatten a message's content (string or content blocks) to its text. */
export function messageText(
  content: string | ContentBlock[] | undefined,
): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

export interface CurrentUserTurn {
  /** The tail message when it is a user turn, else null. Never an earlier message. */
  message: ChatMessage | null;
  text: string;
  attachments: AttachmentRef[];
  /** The tail carries a legacy inline image block rather than an attachment reference. */
  hasInlineMedia: boolean;
  /** A genuinely new user turn: role user, carrying no tool envelope. */
  isFresh: boolean;
  carriesToolEnvelope: boolean;
}

function carriesToolEnvelope(content: ChatMessage["content"]): boolean {
  return (
    Array.isArray(content) &&
    content.some(
      (block) => block?.type === "tool_call" || block?.type === "tool_result",
    )
  );
}

/** Read only the tail message when it is a user turn. */
export function currentUserTurn(request: AgentRunRequest): CurrentUserTurn {
  const messages = request.messages ?? [];
  const tail = messages[messages.length - 1];
  if (!tail || tail.role !== "user") {
    return {
      message: null,
      text: "",
      attachments: [],
      hasInlineMedia: false,
      isFresh: false,
      carriesToolEnvelope: false,
    };
  }

  const attachments: AttachmentRef[] = [];
  let hasInlineMedia = false;
  if (Array.isArray(tail.content)) {
    for (const block of tail.content) {
      hasInlineMedia ||=
        isLegacyInlineImageBlock(block) || isUnreadableImageBlock(block);
      const attachmentBlock = block as ContentBlock & {
        attachmentId?: unknown;
        filename?: unknown;
        size?: unknown;
      };
      if (
        attachmentBlock?.type !== "attachment" ||
        typeof attachmentBlock.attachmentId !== "string"
      ) {
        continue;
      }
      attachments.push({
        attachmentId: attachmentBlock.attachmentId,
        ...(typeof attachmentBlock.filename === "string"
          ? { filename: attachmentBlock.filename }
          : {}),
        ...(typeof block.mimeType === "string"
          ? { mediaType: block.mimeType }
          : {}),
        ...(typeof attachmentBlock.size === "number"
          ? { size: attachmentBlock.size }
          : {}),
      });
    }
  }

  const toolEnvelope = carriesToolEnvelope(tail.content);
  return {
    message: tail,
    text: messageText(tail.content),
    attachments,
    hasInlineMedia,
    isFresh: !toolEnvelope,
    carriesToolEnvelope: toolEnvelope,
  };
}

/**
 * True when the turn carries something the person actually sent: text, an attachment, or inline
 * media. The single admission rule for "new user content", so callers that decide freshness,
 * boundaries, or persistence cannot drift apart on an attachment-only or image-only turn.
 */
export function userTurnCarriesContent(turn: CurrentUserTurn): boolean {
  return (
    turn.text.trim() !== "" ||
    turn.attachments.length > 0 ||
    turn.hasInlineMedia
  );
}

/**
 * Approval-resume fallback: scan backward for the most recent non-empty user text. Use
 * currentUserTurn for the current turn.
 */
export function resolvePromptText(request: AgentRunRequest): string {
  const messages = request.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const text = messageText(messages[i].content);
      if (text) return text;
    }
  }
  return "";
}

/**
 * The session turn this run belongs to, written as `ag.turn.id` on every span. A run with no
 * session has no turn: the server still mints a `turnId` for it, but its spans carry no turn id.
 */
export function spanTurnId(request: AgentRunRequest): string | undefined {
  if (!request.sessionId?.trim()) return undefined;
  return (request.sessionTurnId ?? request.turnId)?.trim() || undefined;
}

/** Prefer the platform conversation id, falling back to the harness's ephemeral id. */
export function resolveRunSessionId(
  request: AgentRunRequest,
  fallback: string,
): string {
  return request.sessionId && request.sessionId.trim()
    ? request.sessionId
    : fallback;
}

/**
 * Recognize the legacy inline-image shapes still sent by the playground. Keep this shape
 * predicate at the protocol boundary so current-turn admission and ACP image extraction cannot
 * drift apart.
 */
export function isLegacyInlineImageBlock(
  block: ContentBlock | null | undefined,
): block is ContentBlock & { type: "image" } {
  return (
    block?.type === "image" &&
    ((typeof block.uri === "string" && block.uri.startsWith("data:")) ||
      (typeof block.data === "string" && block.data.length > 0))
  );
}

/** An image block with neither data nor a link: the turn reports it as not delivered. */
export function isUnreadableImageBlock(
  block: ContentBlock | null | undefined,
): block is ContentBlock & { type: "image" } {
  return (
    block?.type === "image" && !isLegacyInlineImageBlock(block) && !block.uri
  );
}
