/**
 * A tool call whose caller gives up stops on the API too.
 *
 * `wait_for_sessions` may wait up to 10 minutes on the API. When the harness gave up on the call
 * (its own tool timeout, or `notifications/cancelled`), the runner used to keep the API request
 * open, and the wait there could consume a child update that nobody then read. The writer now
 * leaves a cancel marker, the relay aborts the call, and the API sees its request close.
 *
 * Also covered: the relay names the harness's tool-call limit to the API in a header, so the API
 * can end a wait in time.
 *
 * Run: pnpm exec vitest run tests/unit/relay-cancel.test.ts
 */
import { afterEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ResolvedToolSpec } from "../../src/protocol.ts";
import {
  harnessToolCallBudgetMs,
  CODEX_MCP_TOOL_TIMEOUT_MS,
} from "../../src/engines/sandbox_agent/runtime-policy.ts";
import { DEFAULT_TOOL_CALL_TIMEOUT_MS } from "../../src/engines/sandbox_agent/run-limits.ts";
import { TOOL_CALL_BUDGET_HEADER } from "../../src/tools/callback.ts";
import { relayToolCall } from "../../src/tools/relay-client.ts";
import { RELAY_CANCEL_SUFFIX } from "../../src/tools/relay-protocol.ts";
import { localRelayHost, startToolRelay } from "../../src/tools/relay.ts";
import { startInternalToolMcpServer } from "../../src/tools/tool-mcp-http.ts";
import { runToolMcpStdio } from "../../src/tools/tool-mcp-stdio.ts";
import { PassThrough } from "node:stream";
import { fixedToolCallback } from "../utils/tool-callback.ts";

let server: Server | undefined;
const dirs: string[] = [];

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve(),
  );
  server = undefined;
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agenta-relay-cancel-"));
  dirs.push(dir);
  return dir;
}

/**
 * A /tools/call endpoint. `answer` undefined: it never answers, so only an abort ends a request.
 * Otherwise it answers every request with that text.
 */
async function endpoint(answer?: string): Promise<{
  url: string;
  headers: IncomingHttpHeaders[];
  closed: () => number;
}> {
  const headers: IncomingHttpHeaders[] = [];
  let closed = 0;
  server = createServer((req, res) => {
    headers.push(req.headers);
    res.on("close", () => {
      if (!res.writableFinished) closed += 1;
    });
    if (answer === undefined) return;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          call: {
            data: { content: answer },
            status: { code: "STATUS_CODE_OK" },
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/api/tools/call`,
    headers,
    closed: () => closed,
  };
}

const WAIT_SPEC: ResolvedToolSpec = {
  name: "wait_for_sessions",
  kind: "callback",
  callRef: "tools.agenta.wait_for_sessions",
  permission: "allow",
  timeoutMs: 660_000,
};

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !check()) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
}

describe("a withdrawn relay call", () => {
  it("a cancel marker aborts the API call and writes no answer", async () => {
    const api = await endpoint();
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
    );
    try {
      await relay.ready;
      writeFileSync(
        join(dir, "call-1.req.json"),
        JSON.stringify({
          toolName: WAIT_SPEC.name,
          toolCallId: "call-1",
          args: {},
        }),
      );
      assert.ok(
        await until(() => api.headers.length === 1, 5000),
        "the call started",
      );

      writeFileSync(join(dir, `call-1${RELAY_CANCEL_SUFFIX}`), "{}");
      assert.ok(
        await until(() => api.closed() === 1, 3000),
        "the relay closed its /tools/call request",
      );
      assert.ok(
        await until(
          () => !existsSync(join(dir, `call-1${RELAY_CANCEL_SUFFIX}`)),
          3000,
        ),
        "the relay removed the cancel marker",
      );
      // Give a late write the time it would need, then check that none happened.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(
        existsSync(join(dir, "call-1.res.json")),
        false,
        "nobody reads the answer, so none is written",
      );
    } finally {
      await relay.stop();
    }
  });

  it("a cancel marker for a call that is not running is only removed", async () => {
    const api = await endpoint("ok");
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
    );
    try {
      await relay.ready;
      writeFileSync(join(dir, `ghost${RELAY_CANCEL_SUFFIX}`), "{}");
      assert.ok(
        await until(
          () => !existsSync(join(dir, `ghost${RELAY_CANCEL_SUFFIX}`)),
          3000,
        ),
      );
      assert.equal(api.headers.length, 0);
    } finally {
      await relay.stop();
    }
  });

  it("the writer withdraws its request when its caller aborts", async () => {
    const dir = tempDir();
    const caller = new AbortController();
    const call = relayToolCall(
      dir,
      "wait_for_sessions",
      "call-2",
      {},
      660_000,
      caller.signal,
    );
    assert.ok(
      await until(() => existsSync(join(dir, "call-2.req.json")), 2000),
    );
    caller.abort();
    await assert.rejects(call, /aborted/);
    assert.deepEqual(readdirSync(dir).sort(), [`call-2${RELAY_CANCEL_SUFFIX}`]);
  });
});

describe("a stopped turn and its in-flight relay calls", () => {
  it("stop({ abortInFlight }) aborts the API call and answers the writer", async () => {
    const api = await endpoint();
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
    );
    await relay.ready;
    writeFileSync(
      join(dir, "call-9.req.json"),
      JSON.stringify({
        toolName: WAIT_SPEC.name,
        toolCallId: "call-9",
        args: {},
      }),
    );
    assert.ok(
      await until(() => api.headers.length === 1, 5000),
      "the call started",
    );
    const stoppedAt = Date.now();
    await relay.stop({ abortInFlight: true });
    assert.ok(
      Date.now() - stoppedAt < 2000,
      "stop did not drain the long wait",
    );
    assert.ok(
      await until(() => api.closed() === 1, 3000),
      "the API request closed when the turn stopped",
    );
    assert.ok(
      existsSync(join(dir, "call-9.res.json")),
      "the writer gets an answer, so it does not wait out its own limit",
    );
  });
});

describe("the loopback MCP server and a cancelled tools/call", () => {
  async function post(
    url: string,
    token: string,
    body: unknown,
  ): Promise<Response> {
    return fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    });
  }

  it("notifications/cancelled stops the call on the API", async () => {
    const api = await endpoint();
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
    );
    const mcp = await startInternalToolMcpServer([WAIT_SPEC], dir);
    try {
      await relay.ready;
      // Claude Code keeps the HTTP request open after its tool timeout and sends a cancellation.
      const pending = post(mcp.url, mcp.authorizationToken, {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: WAIT_SPEC.name, arguments: { session_ids: ["s"] } },
      });
      assert.ok(
        await until(() => api.headers.length === 1, 5000),
        "the call started",
      );

      const cancelled = await post(mcp.url, mcp.authorizationToken, {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 7, reason: "timeout" },
      });
      assert.equal(cancelled.status, 202);
      assert.ok(
        await until(() => api.closed() === 1, 3000),
        "the API request closed after the cancellation",
      );
      const answered = await pending;
      assert.equal(
        answered.status,
        202,
        "a cancelled call gets no JSON-RPC result",
      );
    } finally {
      await mcp.close();
      await relay.stop();
    }
  });

  it("cancelling one call in a batch leaves its sibling running", async () => {
    const api = await endpoint();
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
    );
    const mcp = await startInternalToolMcpServer([WAIT_SPEC], dir);
    try {
      await relay.ready;
      // Two calls whose ids differ only in their JSON type: `10` and `"10"`.
      const call = (id: number | string) => ({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: WAIT_SPEC.name, arguments: { session_ids: ["s"] } },
      });
      void post(mcp.url, mcp.authorizationToken, [call(10), call("10")]).catch(
        () => {},
      );
      assert.ok(
        await until(() => api.headers.length === 2, 5000),
        "both calls started",
      );

      await post(mcp.url, mcp.authorizationToken, {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 10, reason: "timeout" },
      });
      assert.ok(
        await until(() => api.closed() === 1, 3000),
        "the cancelled call closed on the API",
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(api.closed(), 1, "the sibling call is still running");
    } finally {
      await relay.stop({ abortInFlight: true });
      await mcp.close();
    }
  });

  it("a closed HTTP request stops the call on the API", async () => {
    const api = await endpoint();
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
    );
    const mcp = await startInternalToolMcpServer([WAIT_SPEC], dir);
    const client = new AbortController();
    try {
      await relay.ready;
      const pending = fetch(mcp.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${mcp.authorizationToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: WAIT_SPEC.name, arguments: { session_ids: ["s"] } },
        }),
        signal: client.signal,
      }).catch(() => undefined);
      assert.ok(
        await until(() => api.headers.length === 1, 5000),
        "the call started",
      );
      client.abort();
      await pending;
      assert.ok(
        await until(() => api.closed() === 1, 3000),
        "the API request closed after the client went away",
      );
    } finally {
      await mcp.close();
      await relay.stop();
    }
  });
});

describe("the in-sandbox stdio shim and a cancelled tools/call", () => {
  it("withdraws the relay request and writes no result", async () => {
    const dir = tempDir();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: any[] = [];
    output.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf-8").split("\n")) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
    });
    const done = runToolMcpStdio(
      [{ name: WAIT_SPEC.name, timeoutMs: WAIT_SPEC.timeoutMs }],
      dir,
      input,
      output,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 40,
        method: "tools/call",
        params: { name: WAIT_SPEC.name, arguments: {} },
      })}\n`,
    );
    assert.ok(
      await until(
        () => readdirSync(dir).some((f) => f.endsWith(".req.json")),
        2000,
      ),
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 40 },
      })}\n`,
    );
    assert.ok(
      await until(
        () => readdirSync(dir).some((f) => f.endsWith(RELAY_CANCEL_SUFFIX)),
        2000,
      ),
      "the shim left a cancel marker",
    );
    assert.equal(
      readdirSync(dir).some((f) => f.endsWith(".req.json")),
      false,
      "the unclaimed request is gone",
    );
    input.end();
    await done;
    assert.equal(
      lines.some((l) => l.id === 40),
      false,
      "no result for a cancelled call",
    );
  });
});

describe("the harness's tool-call limit", () => {
  it("rides every relayed platform-op call as a header", async () => {
    const api = await endpoint("done");
    const dir = tempDir();
    const relay = startToolRelay(
      localRelayHost(),
      dir,
      [WAIT_SPEC],
      fixedToolCallback({ endpoint: api.url, authorization: "ApiKey secret" }),
      undefined,
      undefined,
      undefined,
      { toolCallBudgetMs: 60_000 },
    );
    try {
      await relay.ready;
      const text = await relayToolCall(
        dir,
        WAIT_SPEC.name,
        "call-3",
        {},
        660_000,
      );
      assert.equal(text, "done");
      assert.equal(api.headers[0]?.[TOOL_CALL_BUDGET_HEADER], "60000");
    } finally {
      await relay.stop();
    }
  });

  it("is the harness's own limit", () => {
    assert.equal(
      harnessToolCallBudgetMs("claude", false),
      DEFAULT_TOOL_CALL_TIMEOUT_MS,
    );
    assert.equal(
      harnessToolCallBudgetMs("codex", false),
      CODEX_MCP_TOOL_TIMEOUT_MS,
    );
    assert.equal(
      harnessToolCallBudgetMs(undefined, true),
      DEFAULT_TOOL_CALL_TIMEOUT_MS,
    );
    assert.equal(harnessToolCallBudgetMs("unknown", false), undefined);
  });
});
