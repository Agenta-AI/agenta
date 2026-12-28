/**
 * The runner log names a tool call and how it failed. It never holds what the tool answered or
 * what the call was asked to do.
 *
 * Run: pnpm exec vitest run tests/unit/tool-log-content.test.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { attachPermissionResponder } from "../../src/engines/sandbox_agent/acp-interactions.ts";
import { buildClientToolRelay } from "../../src/engines/sandbox_agent/client-tools.ts";
import { loggableToolName } from "../../src/responder.ts";
import { callAgentaTool } from "../../src/tools/callback.ts";
import { callDirect } from "../../src/tools/direct.ts";
import { describeFailedAnswer, describeToolFailure } from "../../src/tools/failure-log.ts";
import { runToolMcpStdio } from "../../src/tools/tool-mcp-stdio.ts";

const PRIVATE = "private words";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function captureErrors(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.join(" "));
  });
  return lines;
}

describe("describeFailedAnswer", () => {
  it("gives the status, the size and a code-shaped error code", () => {
    const body = JSON.stringify({ detail: { code: "out_of_scope", message: PRIVATE } });
    assert.equal(
      describeFailedAnswer(422, body),
      `HTTP 422 bytes=${Buffer.byteLength(body)} code=out_of_scope`,
    );
    const reason = JSON.stringify({ detail: { reason: "expired_signature" } });
    assert.match(describeFailedAnswer(401, reason), / code=expired_signature$/);
  });

  it("drops a code that is free text, and an answer without a code", () => {
    for (const body of [
      JSON.stringify({ detail: { code: `Not a code: ${PRIVATE}` } }),
      JSON.stringify({ detail: PRIVATE }),
      `<html>${PRIVATE}</html>`,
      "null",
      "",
    ]) {
      assert.equal(
        describeFailedAnswer(500, body),
        `HTTP 500 bytes=${Buffer.byteLength(body)}`,
      );
    }
  });
});

describe("tool requests", () => {
  it("a tool that answers with an error reaches the model in full and the log as a code", async () => {
    const content = JSON.stringify({ code: "invalid_arguments", message: PRIVATE });
    const body = { call: { data: { content }, status: { code: "STATUS_CODE_ERROR", message: PRIVATE } } };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 200 }));

    const error = await callAgentaTool("http://agenta.local/tools/call", "t", "send", "c-1", {}).then(
      () => undefined,
      (err: Error) => err,
    );

    assert.equal(error?.message, `tool call send failed: ${PRIVATE}\n${content}`);
    assert.equal(
      describeToolFailure(error),
      `the tool answered with an error bytes=${content.length} code=invalid_arguments`,
    );
    assert.equal(describeToolFailure(new Error("tool call send failed: HTTP 502")), "tool call send failed: HTTP 502");
  });

  it("a parser message, which quotes the answer, is not logged", () => {
    let error: unknown;
    try {
      JSON.parse(PRIVATE);
    } catch (err) {
      error = err;
    }
    assert.match(String(error), /private/);
    assert.equal(describeToolFailure(error), "the answer is not JSON");
  });

  it("a direct call logs its tool, method and status, not the URL or the answer", async () => {
    const lines = captureErrors();
    const url = `https://agenta.example/api/items/${encodeURIComponent(PRIVATE)}`;
    vi.stubGlobal("fetch", async () => new Response(PRIVATE, { status: 500 }));
    await assert.rejects(callDirect("GET", url, undefined, {}, { toolName: "read_item" }));
    vi.stubGlobal("fetch", async () => {
      throw new Error("fetch failed");
    });
    await assert.rejects(callDirect("GET", url, undefined, {}, { toolName: "read_item" }));

    assert.deepEqual(lines, [
      `direct tool call read_item GET returned HTTP 500 bytes=${PRIVATE.length}`,
      "direct tool call read_item GET transport error: fetch failed",
    ]);
  });

  it("the debug lines of a callback leave the answer out, also when the call works", async () => {
    vi.stubEnv("AGENTA_RUNNER_DEBUG_TOOLS", "1");
    const lines = captureErrors();
    const body = JSON.stringify({ call: { data: { content: PRIVATE } } });
    vi.stubGlobal("fetch", async () => new Response(body, { status: 200 }));

    const text = await callAgentaTool("http://agenta.local/tools/call", "t", "send", "c-1", {
      note: PRIVATE,
    });

    assert.equal(text, PRIVATE);
    assert.ok(lines.some((line) => line.includes(`HTTP 200 bytes=${body.length}`)));
    assert.ok(!lines.join("\n").includes(PRIVATE));
  });

  it("the debug line of a client tool names the decision, not its output", async () => {
    vi.stubEnv("AGENTA_RUNNER_DEBUG_TOOLS", "1");
    const lines: string[] = [];
    const relay = buildClientToolRelay({
      responder: {
        onPermission: async () => ({ kind: "deny" }) as const,
        onClientTool: async () => ({ kind: "fulfilled", output: PRIVATE }) as const,
      },
      run: { emitEvent: () => {}, wasForceSettled: () => false },
      pause: { markPausedToolCall: () => {}, pause: () => {} },
      recordPendingInteraction: () => {},
      log: (line) => lines.push(line),
    });

    await relay.onClientTool({
      id: "i-1",
      toolCallId: "tc-1",
      toolName: "ask",
      input: {},
      spec: { name: "ask", kind: "client" },
    });

    assert.deepEqual(lines, ["[client-tool] ask id=tc-1 kind=client decision=fulfilled"]);
  });

  it("a line that is not JSON is logged by its length", async () => {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const dir = mkdtempSync(join(tmpdir(), "agenta-tool-log-"));
    try {
      const input = new PassThrough();
      const done = runToolMcpStdio([], dir, input, new PassThrough());
      // The parser quotes this line in its message.
      input.write(`${PRIVATE}\n`);
      input.end();
      await done;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(written.join("")).toContain(`parse error: line of ${PRIVATE.length} characters`);
    expect(written.join("")).not.toContain(PRIVATE);
  });
});

describe("tool names in approval lines", () => {
  it("keeps a plain name and replaces display text", () => {
    for (const name of ["Bash", "mcp__github__get-issue", "mcp.server.tool"]) {
      assert.equal(loggableToolName(name, { command: "ls" }), name);
    }
    assert.equal(loggableToolName("cat notes.txt", {}), "<display text, 13 characters>");
    assert.equal(loggableToolName("notes.txt", { path: "notes.txt" }), "<display text, 9 characters>");
    assert.equal(loggableToolName(undefined, undefined), "?");
  });

  it.each([`echo "${PRIVATE}"`, "private-script.sh"])("a Codex gate does not log its command: %s", async (command) => {
    const lines: string[] = [];
    let ask: ((request: unknown) => void) | undefined;
    attachPermissionResponder({
      session: {
        onPermissionRequest: (handler: (request: unknown) => void) => {
          ask = handler;
        },
        respondPermission: async () => {},
      },
      run: { emitEvent: () => {} },
      responder: {
        onPermission: async () => ({ kind: "allow" }) as const,
        onClientTool: async () => ({ kind: "deny" }) as const,
      },
      acpAgent: "codex",
      log: (line: string) => lines.push(line),
    } as never);

    ask?.({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-1", title: command, kind: "execute", rawInput: { command } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.ok(lines.some((line) => line.includes('"argKeys":["command"]')));
    assert.ok(!lines.join("\n").includes(command));
    assert.ok(!lines.join("\n").includes(PRIVATE));
  });
});
