/**
 * The `/run` wire contract, asserted from the TypeScript (consumer) side against the shared
 * golden fixtures. The Python (producer) side asserts the same files in
 * `sdks/python/oss/tests/pytest/unit/agents/test_wire_contract.py`; this is the other half it
 * names ("the TS side asserts the same files").
 *
 * Two layers, because `protocol.ts` is types only (erased at runtime):
 *  - COMPILE-TIME: a key list mirrored from the Python `KNOWN_REQUEST_KEYS`, assigned to
 *    `(keyof AgentRunRequest)[]`. If `protocol.ts` renames or drops a field the wire still
 *    emits, this fails `tsc`.
 *  - RUNTIME: load each golden file and assert its real shape, exercising the runner's own
 *    helpers (`resolvePromptText`, `resolveRunSessionId`, `messageText`).
 *
 * If a field is added/renamed/removed on the wire, update the golden, then `protocol.ts` and
 * the key lists here, deliberately.
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/wire-contract.test.ts)
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { loadGolden } from "../utils/golden.ts";
import {
  type AgentRunRequest,
  type AgentRunResult,
  type HarnessCapabilities,
  messageText,
  resolvePromptText,
  resolveRunSessionId,
} from "../../src/protocol.ts";
import { selectRunDrives } from "../../src/engines/sandbox_agent/run-drives.ts";

// Mirror of KNOWN_REQUEST_KEYS in the Python test: the full set of top-level keys the wire
// may emit. AgentRunRequest must declare every one.
const KNOWN_REQUEST_KEYS = [
  "harness",
  "sandbox",
  "sessionId",
  "agentsMd",
  "model",
  "connection",
  "harnessMode",
  "modelCapabilities",
  "modelConnection",
  "messages",
  "context",
  "telemetry",
  "runContext",
  "tools",
  "customTools",
  "mcpServers",
  "toolCallback",
  "permissions",
  "gatewayPolicy",
  "platformInstructions",
  "turnContext",
  "systemPrompt",
  "appendSystemPrompt",
  "skills",
  "sandboxPermission",
  "sandboxCredentials",
  "harnessFiles",
  "drives",
  "homeDrive",
  "hasSessionDrive",
  "turnId",
  "sessionTurnId",
  "detached",
  "projectId",
  "controlCommandId",
  "effectiveParameters",
] as const;

// COMPILE-TIME drift guard: every wire key must be a field of AgentRunRequest. Drop or rename
// a field in protocol.ts and this assignment stops typechecking.
const _requestKeysExistOnType: readonly (keyof AgentRunRequest)[] =
  KNOWN_REQUEST_KEYS;
void _requestKeysExistOnType;

// qa.md case C27: the TS declaration must accept exactly the object the Python producer
// emits, `readOnly: null` included. Declaring `boolean | undefined` instead of
// `boolean | null` stops `tsc` on this assignment, which is the drift the case exists to
// catch. The runtime half is `gateway connection request` below, which asserts the real
// Python golden deep-equals this fixture, so the two languages cannot drift apart silently:
// the type says what TS accepts, and the fixture says what Python actually sent.
const GATEWAY_POLICY: NonNullable<AgentRunRequest["gatewayPolicy"]> = {
  integrations: {
    github: {
      provider: "composio",
      connection: "github-work",
      toolkitVersion: "20250827_00",
      tools: {
        GET_ISSUE: { permission: "allow", readOnly: true },
        CREATE_ISSUE: { permission: "ask", readOnly: false },
        RUN_WORKFLOW: { permission: "deny", readOnly: null },
      },
    },
  },
};

// The account form: keyed `<integration>:<account>` with both fields, beside an entry without an
// account that keeps the plain form. Typed, so a dropped `integration` or `account` on
// `GatewayIntegrationPolicy` stops `tsc`.
const MULTI_ACCOUNT_GATEWAY_POLICY: NonNullable<AgentRunRequest["gatewayPolicy"]> = {
  integrations: {
    "gmail:work": {
      integration: "gmail",
      account: "work",
      provider: "composio",
      connection: "gmail-main-7mx",
      toolkitVersion: "20250901_00",
      tools: {
        FETCH_EMAILS: { permission: "allow", readOnly: true },
        SEND_EMAIL: { permission: "ask", readOnly: false },
      },
    },
    "gmail:personal": {
      integration: "gmail",
      account: "personal",
      provider: "composio",
      connection: "gmail-secondary-xyz",
      toolkitVersion: "20250901_00",
      tools: {
        FETCH_EMAILS: { permission: "allow", readOnly: true },
        SEND_EMAIL: { permission: "deny", readOnly: false },
      },
    },
    slack: {
      provider: "composio",
      connection: "slack-main-q2c",
      toolkitVersion: "20250827_00",
      tools: {
        SEND_MESSAGE: { permission: "ask", readOnly: false },
      },
    },
  },
};

describe("wire contract: requests (vs Python golden)", () => {
  for (const name of [
    "run_request.pi_core.json",
    "run_request.claude.json",
    "run_request.codex.json",
    "run_request.attachment.json",
    "run_request.gateway_connection.json",
    "run_request.gateway_connection.multi_account.json",
    "run_request.subscription_connection.json",
  ]) {
    it(`${name}: every top-level key is known to AgentRunRequest`, () => {
      const req = loadGolden(name) as Record<string, unknown>;
      for (const key of Object.keys(req)) {
        assert.ok(
          (KNOWN_REQUEST_KEYS as readonly string[]).includes(key),
          `golden request key '${key}' is not in KNOWN_REQUEST_KEYS / AgentRunRequest`,
        );
      }
    });
  }

  it("pi_core request: carries the configured drives with access filled in, and the home", () => {
    const req = loadGolden("run_request.pi_core.json") as AgentRunRequest;
    assert.deepEqual(req.drives, [
      { slug: "quote-agent-files", access: "read-write" },
      { slug: "price-lists", access: "read" },
      { slug: "team-notes", access: "read-write" },
    ]);
    assert.equal(req.homeDrive, "quote-agent-files");
    assert.equal(req.hasSessionDrive, true);
    assert.deepEqual(selectRunDrives(req), {
      session: !!req.sessionId?.trim(),
      legacyAgentDrive: false,
      drives: [
        { slug: "quote-agent-files", access: "read-write", isHome: true },
        { slug: "price-lists", access: "read", isHome: false },
        { slug: "team-notes", access: "read-write", isHome: false },
      ],
    });
  });

  it("codex request: an empty drive list, no home and no session drive", () => {
    const req = loadGolden("run_request.codex.json") as AgentRunRequest;
    assert.deepEqual(req.drives, []);
    assert.equal(req.homeDrive, null);
    assert.equal(req.hasSessionDrive, false);
    assert.deepEqual(selectRunDrives(req), { session: false, legacyAgentDrive: false, drives: [] });
  });

  it("claude request: a legacy configuration sends no drives and no home", () => {
    const req = loadGolden("run_request.claude.json") as AgentRunRequest;
    assert.equal(req.drives, undefined);
    assert.equal("homeDrive" in req, false);
    assert.equal(req.hasSessionDrive, true);
    assert.equal(
      selectRunDrives(req).legacyAgentDrive,
      !!req.runContext?.workflow?.artifact?.id?.trim(),
    );
  });

  it("attachment request: carries the resource handle and resolved modalities", () => {
    const req = loadGolden("run_request.attachment.json") as AgentRunRequest;
    assert.deepEqual(req.modelCapabilities, {
      inputModalities: ["text", "image"],
    });
    assert.ok(Array.isArray(req.messages?.[0]?.content));
    const content = req.messages[0].content;
    assert.deepEqual(content[0], {
      type: "attachment",
      attachmentId: "019c471b-5b91-71d2-9d4b-5486013e6e9b",
      filename: "photo.png",
      mimeType: "image/png",
      size: 482113,
    });
    assert.equal(resolvePromptText(req), "Describe this image.");
  });

  it("pi request: shape, tool axes, and the runner helpers", () => {
    const req = loadGolden("run_request.pi_core.json") as AgentRunRequest;
    assert.equal(req.harness, "pi_core");
    assert.equal(
      req.turnContext,
      '## This session\n\nThis session is named "Q3 notes".',
    );
    assert.equal("sessionContext" in req, false);
    assert.ok(Array.isArray(req.messages));
    // The serializer emits `messages` only; the runner derives the latest turn.
    assert.equal(resolvePromptText(req), "hi");
    assert.equal(messageText(req.messages![0].content), "hi");
    // The platform session id wins over the runner fallback.
    assert.equal(resolveRunSessionId(req, "runner-ephemeral"), "sess-1");
    // The custom-tool axes reach the runner intact.
    const tool = req.customTools![0];
    assert.equal(tool.kind, "callback");
    assert.ok(
      tool.callRef && tool.callRef.length > 0,
      "callback tool carries its callRef",
    );
    assert.deepEqual(tool.contextBindings, {
      "target.workflow_variant_id": "$ctx.workflow.variant.id",
    });
    assert.equal(tool.timeoutMs, 120000);
    // The Composio read-only hint reaches the runner as `readOnly`.
    assert.equal(tool.readOnly, true);
    // No explicit author permission is derived onto the tool spec; the plan decides it.
    assert.equal(tool.permission, undefined);
    assert.deepEqual(req.permissions, { default: "allow_reads" });
    // Compatibility only: a current runner ignores `tools`, but the SDK still ships all seven
    // built-in names so a runner from before the rework activates the same set.
    assert.deepEqual(req.tools, [
      "read",
      "bash",
      "edit",
      "write",
      "grep",
      "find",
      "ls",
    ]);
    // The direct-call tool (direct-call tools, Phase 1) reaches the runner carrying its `call`
    // descriptor and NO `callRef` (the `call` XOR `callRef` rule). Plumbing only here: the runner
    // forwards it opaquely; no dispatch branch reads it yet.
    const direct = req.customTools![1];
    assert.equal(direct.kind, "callback");
    assert.equal(direct.callRef, undefined);
    assert.equal(direct.call!.method, "POST");
    assert.equal(direct.call!.path, "/api/workflows/invoke");
    assert.equal(direct.call!.args_into, "data.inputs");
    assert.deepEqual(direct.call!.body, {
      references: { workflow_revision: { id: "rev_abc123" } },
    });
    // The run's own context (direct-call tools, Phase 3a) reaches the runner as `runContext`, with
    // snake_case inner keys (the `$ctx.<key>` binding namespace) and the workflow grouped into the
    // platform's artifact / variant / revision entities. The runner fills a tool's `call.context`
    // from this blob at dispatch (see tools/direct.ts `assembleBody`); the model never reads it.
    assert.equal(req.runContext!.run!.kind, "test");
    assert.equal(req.runContext!.workflow!.variant!.id, "var_abc");
    assert.equal(req.runContext!.workflow!.variant!.slug, "weather-agent");
    assert.equal(req.runContext!.workflow!.revision!.id, "rev_abc123");
    assert.equal(req.runContext!.workflow!.is_draft, false);
    assert.equal(
      req.runContext!.trace!.trace_id,
      "0af7651916cd43dd8448eb211c80319c",
    );
    // The conversation id is NOT duplicated in run context; it rides the top-level `sessionId`.
    assert.equal(
      (req.runContext as Record<string, unknown>).session_id,
      undefined,
    );
    assert.equal(req.sessionId, "sess-1");
    // The run's tracing inputs reach the runner grouped by role (trace/telemetry restructure): the
    // per-call W3C propagation under `context.propagation`, and the operator-owned exporter config +
    // capture policy under `telemetry` (the OTLP credential under the standard `authorization`
    // header). No single `trace` bucket mixes the four roles anymore.
    assert.equal(
      req.context!.propagation!.traceparent,
      "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
    );
    assert.equal(req.telemetry!.capture!.content!.enabled, true);
    assert.equal(
      req.telemetry!.exporters!.otlp!.endpoint,
      "https://otlp.example/v1/traces",
    );
    assert.equal(
      req.telemetry!.exporters!.otlp!.headers!.authorization,
      "Access tok-123",
    );
    assert.equal((req as Record<string, unknown>).trace, undefined);
    // Pi exposes the prompt overrides.
    assert.equal(req.systemPrompt, "You are Pi.");
    assert.equal(req.appendSystemPrompt, "Be terse.");
    // The resolved inline skill package reaches the runner with its full nested shape intact:
    // the frontmatter fields, the behavior flags, and each bundled file's `executable` bit.
    const skill = req.skills![0];
    assert.equal(skill.name, "release-notes");
    assert.equal(skill.description, "Draft release notes from a changelog.");
    assert.equal(skill.body, "Read the changelog, then write release notes.");
    assert.equal(skill.disableModelInvocation, true);
    assert.equal(skill.allowExecutableFiles, true);
    assert.equal(skill.files![0].path, "scripts/draft.py");
    assert.equal(skill.files![0].content, "print('draft')");
    assert.equal(skill.files![0].executable, true);
    // The declared sandbox boundary reaches the runner as nested camelCase `sandboxPermission`.
    assert.equal(req.sandboxPermission!.network!.mode, "off");
    assert.deepEqual(req.sandboxPermission!.network!.allowlist, []);
    assert.equal(req.sandboxPermission!.enforcement, "strict");
    // Pi renders no harness config files, so the generic `harnessFiles` is absent.
    assert.equal(req.harnessFiles, undefined);
    // The turn's effective config reaches the runner opaquely; it is echoed onto any gate this
    // turn parks so an out-of-band answer replays THIS config (effective-turn-config plan, T3).
    assert.deepEqual(req.effectiveParameters, {
      agent: {
        instructions: "You are a helpful assistant.",
        llm: { model: "openai-codex/gpt-5.5", provider: "openai" },
        runner: { permissions: { default: "allow_reads" } },
      },
    });
  });

  it("claude request: gates tool use, no prompt overrides, null session id", () => {
    const req = loadGolden("run_request.claude.json") as AgentRunRequest;
    assert.equal(req.harness, "claude");
    assert.deepEqual(req.tools, []); // Claude has no Pi built-ins
    assert.deepEqual(req.permissions, {
      default: "deny",
      rules: [
        { pattern: "WebFetch", permission: "deny" },
        { pattern: "Read", permission: "allow" },
        { pattern: "Bash(npm run:*)", permission: "allow" },
      ],
    });
    assert.equal(req.systemPrompt, undefined); // Claude exposes no prompt overrides
    assert.equal(req.appendSystemPrompt, undefined);
    assert.equal(req.runContext!.run!.kind, "test");
    assert.equal(req.sandboxPermission, undefined); // no boundary declared on this config
    // The Claude harness's permission knobs are translated to a rendered file in Python: the
    // wire carries a generic `harnessFiles` entry the runner writes blind into the cwd.
    const files = req.harnessFiles!;
    assert.equal(files.length, 1);
    assert.equal(files[0].path, ".claude/settings.json");
    const settings = JSON.parse(files[0].content) as {
      permissions: Record<string, unknown>;
    };
    assert.equal(settings.permissions.defaultMode, "acceptEdits");
    assert.deepEqual(settings.permissions.allow, ["Read", "Bash(npm run:*)"]);
    assert.deepEqual(settings.permissions.deny, [
      "WebFetch",
      "mcp__agenta-tools__get_user",
    ]);
    // Claude carries resolved inline skills on the same `skills` seam Pi uses; the runner
    // installs them into Claude's project-local `.claude/skills/<name>` tree. This regressed
    // twice via merge-loss, so the cross-language golden pins it for Claude, not just Pi.
    const skill = req.skills![0];
    assert.equal(skill.name, "release-notes");
    assert.equal(skill.body, "Read the changelog, then write release notes.");
    assert.equal(skill.disableModelInvocation, true);
    assert.equal(skill.files![0].path, "scripts/draft.py");
    assert.equal(skill.files![0].executable, true);
    // A non-session run can never park a gate, so the SDK does not stamp its effective config.
    assert.equal(req.effectiveParameters, undefined);
    // sessionId is null on the wire, so the runner falls back to its ephemeral id.
    assert.equal(
      resolveRunSessionId(req, "runner-ephemeral"),
      "runner-ephemeral",
    );
  });

  it("gateway connection request: the private policy arrives exactly as Python sent it", () => {
    const req = loadGolden(
      "run_request.gateway_connection.json",
    ) as AgentRunRequest;
    // The real Python payload against the type-checked TS fixture. A rename, a dropped
    // `readOnly`, or a permission the TS union does not list fails here or at `tsc`.
    assert.deepEqual(req.gatewayPolicy, GATEWAY_POLICY);
    // `readOnly` is tri-state: null is a REAL value (the catalog carries no hint) and must
    // not arrive as an absent key. `deepEqual` treats the two alike, so check it directly.
    const tools = req.gatewayPolicy!.integrations.github.tools;
    assert.ok(
      "readOnly" in tools.RUN_WORKFLOW,
      "an unknown read-only hint must ride the wire as an explicit null, not a dropped key",
    );
    assert.equal(tools.RUN_WORKFLOW.readOnly, null);
    // The two derived tools ride the ordinary custom-tool seam; only the policy is new.
    assert.deepEqual(
      req.customTools!.map((tool) => tool.callRef),
      ["gateway.search", "gateway.run"],
    );
    // Both carry the coarse `allow` that only opens the harness gate. The authorization
    // boundary is the semantic gate on `gateway.run`, which reads the policy above.
    assert.deepEqual(
      req.customTools!.map((tool) => tool.permission),
      ["allow", "allow"],
    );
  });

  it("multi-account gateway request: account entries arrive exactly as Python sent them", () => {
    const req = loadGolden(
      "run_request.gateway_connection.multi_account.json",
    ) as AgentRunRequest;
    assert.deepEqual(req.gatewayPolicy, MULTI_ACCOUNT_GATEWAY_POLICY);
    // An entry without an account carries neither field, so its shape is the old one.
    assert.equal("integration" in req.gatewayPolicy!.integrations.slack, false);
    assert.equal("account" in req.gatewayPolicy!.integrations.slack, false);
    // `run_tool` gains `account`; `search_tools` does not change.
    const [search, run] = req.customTools!;
    assert.deepEqual(Object.keys(search.inputSchema!.properties as object), [
      "query",
      "integration",
    ]);
    assert.deepEqual(Object.keys(run.inputSchema!.properties as object), [
      "integration",
      "account",
      "tool",
      "arguments",
    ]);
    assert.deepEqual(run.inputSchema!.required, ["integration", "tool", "arguments"]);
  });

  it("subscription connection request: the login arrives exactly as Python sent it", () => {
    const req = loadGolden(
      "run_request.subscription_connection.json",
    ) as AgentRunRequest;
    // The author's choice rides `connection`; the resolved login rides `modelConnection`.
    assert.deepEqual(req.connection, { mode: "self_managed", slug: "chatgpt" });
    assert.equal(req.modelConnection?.credentialMode, "runtime_provided");
    // A hosted subscription run carries NO credential entry: the harness signs in from the login.
    assert.deepEqual(req.modelConnection?.credentials, []);
    const subscription = req.modelConnection?.subscription;
    assert.ok(
      subscription,
      "the subscription block is what makes this run hosted",
    );
    // Nested, field by field: a rename or a dropped counter on either side fails here or at `tsc`.
    assert.equal(subscription.id, "0199-secret-id");
    assert.equal(subscription.slug, "chatgpt");
    assert.equal(subscription.provider, "chatgpt");
    assert.equal(subscription.version, 3);
    assert.equal(subscription.generation, 1);
    assert.deepEqual(subscription.login, {
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      expires: 1789000000000,
      accountId: "acct-1",
    });
  });

  it("codex request: no Pi built-ins, file-free managed auth provider block, managed key", () => {
    const req = loadGolden("run_request.codex.json") as AgentRunRequest;
    assert.equal(req.harness, "codex");
    assert.deepEqual(req.tools, []);
    assert.equal(req.model, "gpt-5.6-luna");
    assert.equal(req.harnessMode, undefined);
    assert.deepEqual(req.permissions, { default: "allow_reads" });
    assert.equal(req.systemPrompt, undefined);
    assert.equal(req.appendSystemPrompt, undefined);
    // A managed codex run carries the file-free auth provider block in `.codex/config.toml` (D-002
    // final ruling): the runner writes it blind; codex reads OPENAI_API_KEY from the daemon env at
    // request time. The secret is NOT in the file (it rides `modelConnection.credentials`).
    const files = req.harnessFiles!;
    assert.equal(files.length, 1);
    assert.equal(files[0].path, ".codex/config.toml");
    assert.match(files[0].content, /model_provider = "agenta-openai"/);
    assert.match(files[0].content, /env_key = "OPENAI_API_KEY"/);
    assert.equal(files[0].content.includes("sk-openai"), false);
    assert.equal(req.sandboxPermission, undefined);
    assert.deepEqual(req.modelConnection?.credentials, [
      {
        binding: { kind: "environment", name: "OPENAI_API_KEY" },
        value: "sk-openai",
        usage: "opaque_http",
      },
    ]);
    assert.equal(
      resolveRunSessionId(req, "runner-ephemeral"),
      "runner-ephemeral",
    );
  });
});

// Mirror of the result capability flags: every camelCase key the wire returns must be a field
// of HarnessCapabilities. Compile-time guard, same idea as the request keys.
const CAPABILITY_KEYS = [
  "textMessages",
  "images",
  "fileAttachments",
  "mcpTools",
  "toolCalls",
  "reasoning",
  "planMode",
  "permissions",
  "usage",
  "streamingDeltas",
  "sessionLifecycle",
] as const;
const _capabilityKeysExistOnType: readonly (keyof HarnessCapabilities)[] =
  CAPABILITY_KEYS;
void _capabilityKeysExistOnType;

describe("wire contract: results (vs Python golden)", () => {
  it("ok result: shape, events, and camelCase capabilities", () => {
    const res = loadGolden("run_result.ok.json") as AgentRunResult & {
      capabilities: Record<string, unknown>;
    };
    assert.equal(res.ok, true);
    assert.equal(res.output, "Hello!");
    assert.deepEqual(
      res.messages!.map((m) => m.role),
      ["assistant"],
    );
    // The wire carries a trailing event with no `type`; the Python consumer drops it on
    // parse, so the TS contract must tolerate it (three typed events survive).
    const typed = res.events!.filter(
      (e) => typeof (e as { type?: unknown }).type === "string",
    );
    assert.deepEqual(
      typed.map((e) => e.type),
      ["message", "usage", "done"],
    );
    // The terminal `done` event carries the run's trace id (durable-replay link to the trace).
    const doneEvent = typed.find((e) => e.type === "done") as {
      traceId?: string;
    };
    assert.equal(doneEvent.traceId, "trace-abc");
    assert.deepEqual(res.usage, {
      input: 10,
      output: 5,
      total: 15,
      cost: 0.001,
    });
    assert.equal(res.stopReason, "end_turn");
    assert.equal(res.sessionId, "sess-42");
    assert.equal(res.model, "gpt-5.5");
    assert.equal(res.traceId, "trace-abc");
    assert.equal(res.sandbox, "inprocess");
    // Capabilities come back camelCase; every key must be known to HarnessCapabilities.
    for (const key of Object.keys(res.capabilities)) {
      assert.ok(
        (CAPABILITY_KEYS as readonly string[]).includes(key),
        `golden capability key '${key}' is not in HarnessCapabilities`,
      );
    }
    assert.equal(res.capabilities.mcpTools, true);
    assert.equal(res.capabilities.images, false);
    assert.equal(res.capabilities.textMessages, true);
  });

  it("error result: ok=false carries the error message", () => {
    const res = loadGolden("run_result.error.json") as AgentRunResult;
    assert.equal(res.ok, false);
    assert.equal(res.error, "model exploded");
  });

  it("error result with errorDetail: a gateway refusal survives structured (WP13)", () => {
    const res = loadGolden("run_result.error_detail.json") as AgentRunResult;
    assert.equal(res.ok, false);
    assert.equal(res.errorDetail?.code, "model_not_allowed");
    assert.equal(res.errorDetail?.retryable, false);
    assert.equal(
      res.errorDetail?.next_step,
      "choose a model the connection allows",
    );
    assert.deepEqual(res.errorDetail?.details, {
      type: "invalid_request_error",
    });
  });

  it("minimal ok result: bare success is valid", () => {
    const res = { ok: true } as AgentRunResult;
    assert.equal(res.ok, true);
    assert.equal(res.output, undefined);
    assert.equal(res.capabilities, undefined);
  });
});

describe("message display contract", () => {
  it("keeps full model input regardless of display override", () => {
    const messages = loadGolden("message_display.json") as NonNullable<
      AgentRunRequest["messages"]
    >;
    assert.equal(messages[1].display_content, "Request");
    assert.equal(messages[2].display_content, null);
    assert.equal(messages[3].display_content, "");
    assert.equal(Object.hasOwn(messages[0], "display_content"), false);
    for (const message of messages) {
      assert.equal(resolvePromptText({ messages: [message] }), message.content);
    }
  });
});
