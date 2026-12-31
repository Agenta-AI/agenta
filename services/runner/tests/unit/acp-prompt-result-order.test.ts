/**
 * A prompt must not return before the turn's last `session/update` notifications reach the
 * session's `onEvent` listeners.
 *
 * The bug being pinned (#8719): the sandbox-agent daemon sends a request's response twice, on
 * the request's POST and on the SSE stream after every notification the agent wrote before it.
 * `acp-http-client` used whichever copy came first. When the POST copy of a `session/prompt`
 * result won, the prompt resolved while the last text chunks were still on the SSE stream, and
 * the runner closed the turn's reply without them. The reply was stored cut off mid-sentence.
 *
 * Two patches close the gap:
 * - patches/acp-http-client@0.4.2.patch holds the POST copy of a prompt result until the SSE
 *   copy arrives, so the result is read after the notifications before it. It pushes the POST
 *   copy after a 5 s wait, with a warning, if the SSE copy never comes.
 * - patches/sandbox-agent@0.4.2.patch makes a prompt wait for the session's observed-envelope
 *   queue, which is what delivers notifications to `onEvent`, before it returns.
 *
 * Run: pnpm exec vitest run tests/unit/acp-prompt-result-order.test.ts
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { AcpHttpClient } from "acp-http-client";
import { SandboxAgent } from "sandbox-agent";

const SESSION_ID = "agent-session-1";

function chunk(text: string) {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SESSION_ID,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  };
}

function sseFrame(sequence: number, payload: unknown): string {
  return `id: ${sequence}\nevent: message\ndata: ${JSON.stringify(payload)}\n\n`;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface FakeDaemonOptions {
  /** How long the SSE stream lags behind the prompt's POST response. */
  sseLagMs: number;
  /** Leave the result off the SSE stream, as when the daemon dropped the event. */
  dropSseResult?: boolean;
  /** Answer the prompt with a JSON-RPC error instead of a result. */
  promptError?: boolean;
  /** Shorten the transport's wait for the SSE copy, so the fallback test runs fast. */
  sseWaitMs?: number;
}

/**
 * A fetch that plays the sandbox-agent daemon for one prompt. The POST for `session/prompt`
 * answers at once. The SSE stream sends the agent's last text chunk and then its own copy of the
 * prompt result, both `sseLagMs` later.
 */
function fakeDaemon(options: FakeDaemonOptions) {
  let promptId: unknown;
  let releaseSse: (() => void) | undefined;
  const sseReady = new Promise<void>((resolve) => {
    releaseSse = resolve;
  });
  const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    if (method === "GET") {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          await sseReady;
          await delay(options.sseLagMs);
          controller.enqueue(encoder.encode(sseFrame(1, chunk(" tail"))));
          if (!options.dropSseResult) {
            controller.enqueue(
              encoder.encode(
                sseFrame(2, { jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } }),
              ),
            );
          }
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
    const message = JSON.parse(String(init?.body));
    if (message.method === "session/prompt") {
      promptId = message.id;
      releaseSse?.();
      const answer = options.promptError
        ? { jsonrpc: "2.0", id: promptId, error: { code: -32603, message: "harness failed" } }
        : { jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } };
      return new Response(JSON.stringify(answer), { status: 200 });
    }
    return new Response(null, { status: 202 });
  };
  return fetchImpl as unknown as typeof fetch;
}

/** Run one prompt and record the order of text chunks and the prompt's return. */
async function promptAndRecord(options: FakeDaemonOptions) {
  const order: string[] = [];
  const client = new AcpHttpClient({
    baseUrl: "http://daemon.invalid",
    fetch: fakeDaemon(options),
    client: {
      sessionUpdate: async (notification: any) => {
        order.push(`chunk:${notification.update.content.text}`);
      },
    },
  });
  if (options.sseWaitMs !== undefined) {
    (client as unknown as { transport: { promptResponseSseWaitMs: number } }).transport.promptResponseSseWaitMs =
      options.sseWaitMs;
  }
  const startedAt = Date.now();
  let error: unknown;
  try {
    await client.prompt({ sessionId: SESSION_ID, prompt: [{ type: "text", text: "hi" }] });
    order.push("prompt returned");
  } catch (err) {
    error = err;
    order.push("prompt failed");
  }
  const elapsedMs = Date.now() - startedAt;
  await client.disconnect().catch(() => {});
  return { order, elapsedMs, error };
}

describe("acp-http-client reads a prompt result in SSE order", () => {
  it("returns the prompt only after a text chunk that the SSE stream delivers late", async () => {
    const { order, elapsedMs } = await promptAndRecord({ sseLagMs: 50 });
    assert.deepEqual(order, ["chunk: tail", "prompt returned"]);
    assert.ok(elapsedMs < 1_000, `the prompt waited for the SSE copy only (${elapsedMs} ms)`);
  });

  it("falls back to the POST copy when the SSE copy never arrives", async () => {
    const { order, elapsedMs } = await promptAndRecord({
      sseLagMs: 50,
      dropSseResult: true,
      sseWaitMs: 300,
    });
    assert.deepEqual(order, ["chunk: tail", "prompt returned"]);
    assert.ok(elapsedMs >= 290, `the prompt waited for the fallback (${elapsedMs} ms)`);
  });

  it("does not hold a prompt error", async () => {
    const { order, error } = await promptAndRecord({ sseLagMs: 500, promptError: true });
    assert.equal(order[0], "prompt failed");
    assert.ok(error);
  });
});

describe("sandbox-agent returns a prompt after its queued events reach onEvent", () => {
  it("delivers an event still in the persistence queue before the prompt returns", async () => {
    const order: string[] = [];
    const record = { id: "local-1", agent: "claude", agentSessionId: SESSION_ID };
    const live = {
      connectionId: "conn-1",
      hasBoundSession: () => true,
      sendSessionMethod: async () => ({ stopReason: "end_turn" }),
    };
    // The real class with only the state this path reads: a fake persist driver whose insert is
    // slow, so the chunk is still queued when the prompt's result comes back.
    const sdk = Object.create(SandboxAgent.prototype);
    Object.assign(sdk, {
      persist: {
        getSession: async () => record,
        updateSession: async () => {},
        listEvents: async () => ({ items: [] }),
        insertEvent: async () => {
          await delay(30);
        },
      },
      eventListeners: new Map(),
      pendingObservedEnvelopePersistenceBySession: new Map(),
      nextSessionEventIndexBySession: new Map(),
      seedSessionEventIndexBySession: new Map(),
      getLiveConnection: async () => live,
      requireSessionRecord: async () => record,
      upsertSessionHandle: () => ({}),
    });
    sdk.onSessionEvent(record.id, (event: any) => {
      order.push(`event:${event.payload.params.update.content.text}`);
    });

    void sdk.enqueueObservedEnvelopePersistence(live, chunk(" tail"), "inbound", record.id);
    await sdk.rawSendSessionMethod(record.id, "session/prompt", { prompt: [] });
    order.push("prompt returned");

    assert.deepEqual(order, ["event: tail", "prompt returned"]);
  });
});
