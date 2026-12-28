/**
 * What a completed tool call reports as its output, per harness wire shape.
 *
 * Claude and Pi close a tool call with an ACP `content` array. codex-acp does not: it closes with
 * a plain OBJECT `rawOutput` whose shape depends on the tool. The reader only understood content
 * arrays, so every codex tool result stored and streamed EMPTY — successes and errors alike — and
 * nothing caught it because this path had no test.
 *
 * The rawOutput fixtures below are the shapes `@agentclientprotocol/codex-acp` 1.7.0 actually
 * builds (`dist/index.js`: `createMcpRawOutput`, `completeCommandExecutionEvent`, and the unified
 * exec function-call path). Keep them faithful to the bundle — a fixture invented here proves
 * nothing about the bridge.
 *
 * Run: pnpm exec vitest run tests/unit/otel-tool-output-text.test.ts
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { createSandboxAgentOtel } from "../../src/tracing/otel.ts";
import type { AgentEvent } from "../../src/protocol.ts";

/** Drive one tool call to completion and return the `tool_result` it records. */
function resultOf(
  update: Record<string, unknown>,
  harness = "codex",
): { output: string; isError: boolean } {
  const run = createSandboxAgentOtel({
    harness,
    model: "openai-codex/gpt-5.5",
  });
  run.start({ prompt: "run it" });
  run.handleUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call_1",
    title: "shell",
    rawInput: { command: ["bash", "-lc", "ls"] },
  });
  run.handleUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call_1",
    status: "completed",
    ...update,
  });
  run.finish();
  const result = run
    .events()
    .find((event) => event.type === "tool_result") as Extract<
    AgentEvent,
    { type: "tool_result" }
  >;
  assert.ok(result, "the completing update must record a tool_result");
  return { output: result.output ?? "", isError: result.isError === true };
}

describe("codex tool results (object rawOutput)", () => {
  it("reports a shell command's output, not an empty string", () => {
    const result = resultOf({
      rawOutput: {
        formatted_output: "AGENTS.md\nREADME.md\n",
        exit_code: 0,
      },
    });
    assert.equal(result.output, "AGENTS.md\nREADME.md\n");
    assert.equal(result.isError, false);
  });

  it("reports the text blocks of a successful MCP call", () => {
    const result = resultOf({
      rawOutput: {
        result: {
          content: [{ type: "text", text: "variant deployed" }],
          isError: false,
        },
        error: null,
      },
    });
    assert.equal(result.output, "variant deployed");
  });

  it("reports a failed MCP call's error message, so the failure is diagnosable", () => {
    const result = resultOf({
      status: "failed",
      rawOutput: {
        result: null,
        error: "MCP server 'agenta' returned: unauthorized (401)",
      },
    });
    assert.equal(result.isError, true);
    assert.match(result.output, /unauthorized \(401\)/);
  });

  it("reports the output of the unified exec path, which sends `{output}`", () => {
    const result = resultOf({
      rawOutput: { output: "hello from the sandbox" },
    });
    assert.equal(result.output, "hello from the sandbox");
  });

  it("keeps the exit code when a command succeeded with no output", () => {
    // Falling through an empty `formatted_output` to the whole object is what keeps a silent
    // command from looking identical to the bug this test pins.
    const result = resultOf({
      rawOutput: { formatted_output: "", exit_code: 0 },
    });
    assert.notEqual(result.output, "");
    assert.match(result.output, /exit_code/);
  });

  it("serializes an object with no known key rather than dropping it", () => {
    const result = resultOf({
      rawOutput: { status: "ok", saved_path: "/w/a.png" },
    });
    assert.notEqual(result.output, "");
    assert.deepEqual(JSON.parse(result.output), {
      status: "ok",
      saved_path: "/w/a.png",
    });
  });
});

describe("codex shell commands (streamed output)", () => {
  /** The frames of one command: `pieces` while it runs, then the completing update. */
  function shellResult(pieces: string[], completion: Record<string, unknown>) {
    const run = createSandboxAgentOtel({ harness: "codex", model: "gpt-6.3-astra" });
    run.start({ prompt: "go" });
    run.handleUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "exec-1",
      kind: "execute",
      title: "ls",
      status: "in_progress",
      rawInput: { command: "ls", cwd: "/w" },
      content: [{ type: "terminal", terminalId: "exec-1" }],
    });
    for (const data of pieces) {
      run.handleUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "exec-1",
        _meta: { terminal_output_delta: { data, terminal_id: "exec-1" } },
      });
    }
    run.handleUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-1",
      status: "completed",
      ...completion,
    });
    run.finish();
    return run
      .events()
      .filter((event) => event.type === "tool_result")
      .map((event) => (event as Extract<AgentEvent, { type: "tool_result" }>).output);
  }
  const exit = (exit_code: number) => ({
    terminal_exit: { exit_code, signal: null, terminal_id: "exec-1" },
  });

  it("joins the pieces that arrived while the command ran", () => {
    assert.deepEqual(shellResult(["AGENTS.md\n", "README.md\n"], { _meta: exit(0) }), [
      "AGENTS.md\nREADME.md\n",
    ]);
  });

  it("reads output that arrives only with the completion", () => {
    const _meta = {
      terminal_output_delta: { data: "hi\n", terminal_id: "exec-1" },
      ...exit(0),
    };
    assert.deepEqual(shellResult([], { _meta }), ["hi\n"]);
  });

  it("prefers the full output when the adapter repeats it", () => {
    const content = [{ type: "content", content: { type: "text", text: "one\ntwo\n" } }];
    assert.deepEqual(shellResult(["one\n"], { content, _meta: exit(0) }), ["one\ntwo\n"]);
  });

  it("prefers the pieces over a rawOutput that holds only the exit code", () => {
    assert.deepEqual(shellResult(["text\n"], { rawOutput: { exit_code: 0 } }), ["text\n"]);
  });

  it("keeps the exit code of a command that printed nothing", () => {
    assert.deepEqual(shellResult([], { status: "failed", _meta: exit(1) }), ['{"exit_code":1}']);
  });
});

describe("the harnesses that already worked stay unchanged", () => {
  it("reads a Claude/Pi content array", () => {
    const result = resultOf(
      { content: [{ content: { type: "text", text: "sunny" } }] },
      "claude",
    );
    assert.equal(result.output, "sunny");
  });

  it("prefers the content array over rawOutput when both are present", () => {
    const result = resultOf(
      {
        content: [{ content: { type: "text", text: "from content" } }],
        rawOutput: { formatted_output: "from rawOutput" },
      },
      "claude",
    );
    assert.equal(result.output, "from content");
  });

  it("reads a plain string rawOutput", () => {
    const result = resultOf({ rawOutput: "plain text output" }, "pi");
    assert.equal(result.output, "plain text output");
  });

  it("records an empty output when the update carries no output at all", () => {
    // Not every close carries a payload (codex-acp closes a fileChange with status only).
    // The fallback must not invent text for an absent rawOutput.
    const result = resultOf({});
    assert.equal(result.output, "");
  });
});
