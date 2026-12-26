/**
 * codex-acp's tool names, commands and failed turns, as the runner reads them.
 *
 * The frames are the ones codex-acp 2.18.0 sent through the sandbox-agent daemon. The first half
 * pins the rewrite; the second drives the real engine, because what matters is that tool policy
 * and the person's error still work on those frames.
 *
 * Run: pnpm exec vitest run tests/unit/codex-frames.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  codexNoticeText,
  normalizeCodexToolCall,
  unwrapShellCommand,
} from "../../src/engines/sandbox_agent/codex-frames.ts";
import { buildGateDescriptor } from "../../src/engines/sandbox_agent/acp-interactions.ts";
import {
  routePermissionRequestToActiveTurn,
  routeSessionEventToActiveTurn,
} from "../../src/engines/sandbox_agent/session-events.ts";
import { runSandboxAgent } from "../../src/engines/sandbox_agent.ts";
import type { AgentEvent, AgentRunRequest } from "../../src/protocol.ts";
import { fakeHarness, type FakeOptions } from "../utils/sandbox-agent-harness.ts";

const MCP_CALL = {
  sessionUpdate: "tool_call",
  toolCallId: "call_9",
  kind: "execute",
  title: "acme: do_thing",
  status: "in_progress",
  rawInput: { server: "acme", tool: "do_thing", arguments: { x: "1" } },
  _meta: { is_mcp_tool_call: true },
};
const SHELL_CALL = {
  sessionUpdate: "tool_call",
  toolCallId: "exec-1",
  kind: "execute",
  title: "touch made.txt && echo hi",
  status: "in_progress",
  rawInput: { command: "/usr/bin/bash -lc 'touch made.txt && echo hi'", cwd: "/w" },
};

describe("normalizeCodexToolCall", () => {
  it("names an MCP call mcp.<server>.<tool>, and leaves that name alone", () => {
    const named = normalizeCodexToolCall(MCP_CALL);
    assert.equal(named.title, "mcp.acme.do_thing");
    assert.deepEqual(named.rawInput, MCP_CALL.rawInput);
    assert.deepEqual(normalizeCodexToolCall(named), named);
  });

  it("does not read a shell call as an MCP call because of its title", () => {
    const call = { ...SHELL_CALL, title: "acme: do_thing", rawInput: { command: "acme: do_thing" } };
    assert.equal(normalizeCodexToolCall(call).title, "acme: do_thing");
  });

  it("gives a shell call the command the model wrote, and does not change its input", () => {
    assert.deepEqual(normalizeCodexToolCall(SHELL_CALL).rawInput, {
      command: "touch made.txt && echo hi",
      cwd: "/w",
    });
    assert.match(SHELL_CALL.rawInput.command, /^\/usr\/bin\/bash/);
  });

  it("passes every other frame through", () => {
    const edit = { sessionUpdate: "tool_call", kind: "edit", title: "Editing files" };
    assert.equal(normalizeCodexToolCall(edit), edit);
    assert.equal(normalizeCodexToolCall(undefined), undefined);
  });
});

describe("unwrapShellCommand", () => {
  for (const [wrapped, command] of [
    ["ls -la", "ls -la"],
    ["bash -lc 'ls -la'", "ls -la"],
    ["/bin/zsh -lc ls", "ls"],
    ['/usr/bin/bash -lc "echo \\"$HOME\\""', 'echo "$HOME"'],
    ['/usr/bin/bash -lc "echo \\$HOME"', "echo $HOME"],
    ["bash --version", "bash --version"],
  ]) {
    it(`reads ${wrapped}`, () => assert.equal(unwrapShellCommand(wrapped), command));
  }
});

describe("codexNoticeText", () => {
  it("reads the adapter's own message and not the model's", () => {
    const chunk = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "no\n\n" } };
    assert.equal(codexNoticeText(chunk), "no");
    assert.equal(codexNoticeText({ ...chunk, messageId: "msg_1" }), undefined);
  });
});

/** The gate the runner builds from one call and its permission request, through the entry points. */
function gateFor(call: any, request: any, acpAgent = "codex") {
  const recorded: AgentEvent[] = [];
  let gate: ReturnType<typeof buildGateDescriptor>["gate"] | undefined;
  const environment: any = {
    logger: () => {},
    plan: { acpAgent, harness: acpAgent },
    currentTurn: {
      handleUpdate: (u: any) =>
        recorded.push({ type: "tool_call", id: u.toolCallId, name: u.title, input: u.rawInput }),
      onPermissionRequest: (req: any) => {
        gate = buildGateDescriptor(
          req,
          req.toolCall,
          { events: () => recorded },
          new Map([["acme", { tools: new Map([["do_thing", "deny" as const]]), newTool: "ask" as const }]]),
          undefined,
          acpAgent === "codex",
        ).gate;
      },
    },
  };
  routeSessionEventToActiveTurn(environment, () => {}, { payload: { params: { update: call } } });
  routePermissionRequestToActiveTurn(environment, request);
  return gate;
}

describe("tool policy on codex-acp 2.18.0 frames", () => {
  it("applies the author's permission for an MCP tool", () => {
    const gate = gateFor(MCP_CALL, {
      id: "perm-1",
      toolCall: { kind: "execute", status: "pending", toolCallId: "call_9" },
      rawRequest: { _meta: { is_mcp_tool_approval: true } },
    });
    assert.equal(gate?.toolName, "mcp.acme.do_thing");
    assert.equal(gate?.serverPermission, "deny");
    assert.deepEqual(gate?.args, { x: "1" });
  });

  it("asks about the command the model wrote", () => {
    const { sessionUpdate, ...toolCall } = SHELL_CALL;
    const gate = gateFor(SHELL_CALL, { id: "perm-2", toolCall });
    assert.equal(gate?.toolName, "touch made.txt && echo hi");
    assert.equal((gate?.args as any)?.command, "touch made.txt && echo hi");
  });

  it("does not touch another harness's frames", () => {
    const { sessionUpdate, ...toolCall } = SHELL_CALL;
    const gate = gateFor(SHELL_CALL, { id: "perm-3", toolCall }, "claude");
    assert.equal((gate?.args as any)?.command, SHELL_CALL.rawInput.command);
  });
});

function runCodex(options: FakeOptions, request: Partial<AgentRunRequest> = {}) {
  const { deps, calls, events } = fakeHarness(options);
  const result = runSandboxAgent(
    { harness: "codex", messages: [{ role: "user", content: "go" }], ...request },
    undefined,
    undefined,
    deps,
  );
  return { result, calls, events };
}

const asEvent = (update: unknown) => ({ payload: { params: { update } } });

describe("a failed Codex turn", () => {
  const failed = () =>
    Object.assign(new Error("Internal agent error: Internal error"), {
      code: -32603,
      data: {
        message: "Codex turn failed.",
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } },
      },
    });
  const notice = (text: string) =>
    asEvent({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${text}\n\n` } });
  const errorsOf = (events: AgentEvent[]) =>
    events.filter((e) => e.type === "error") as Array<Extract<AgentEvent, { type: "error" }>>;

  it("keeps the gateway's code and drops its marker", async () => {
    const refusal =
      "unexpected status 403 Forbidden: Model gpt-5.5 not allowed on custom/or28 " +
      "⟦agenta_code:model_not_allowed⟧, url: https://example.test/v1/responses";
    const { result, events } = runCodex({
      promptEvents: [notice(refusal)],
      output: refusal,
      promptError: failed(),
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    if (settled.ok) return;
    assert.equal(settled.errorDetail?.code, "model_not_allowed");
    const errors = errorsOf(events);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].detail?.code, "model_not_allowed");
    assert.ok(!errors[0].message.includes("agenta_code"), errors[0].message);
  });

  it("reports the provider's reason, not 'Internal error'", async () => {
    const { result } = runCodex({
      promptEvents: [notice("You exceeded your current quota, please check your plan.")],
      promptError: failed(),
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    if (settled.ok) return;
    assert.match(settled.error ?? "", /insufficient credit/);
  });

  it("does not present the model's own text as the reason", async () => {
    const { result } = runCodex({
      promptEvents: [
        asEvent({
          sessionUpdate: "agent_message_chunk",
          messageId: "msg_1",
          content: { type: "text", text: "Half an answer" },
        }),
      ],
      promptError: failed(),
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    if (settled.ok) return;
    assert.ok(!settled.error?.includes("Half an answer"), settled.error);
  });
});
