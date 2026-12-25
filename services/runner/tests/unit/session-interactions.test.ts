/**
 * Unit tests for interaction ingest (sessions/interactions.ts).
 */
import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";

const postedBodies: Array<{url: string; body: unknown; headers: Record<string, string>}> = [];
let fetchFailCount = 0;
// While set, every request fails the way it does while the API container is recreated.
let apiDownUntil = 0;
let attempts = 0;

vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  attempts++;
  const body = init?.body ? JSON.parse(init.body as string) : undefined;
  const headers = Object.fromEntries(
    Object.entries(init?.headers ?? {}) as [string, string][],
  );
  if (Date.now() < apiDownUntil) throw new TypeError("fetch failed");
  if (fetchFailCount > 0) {
    fetchFailCount--;
    return new Response("error", { status: 500 });
  }
  postedBodies.push({ url: url as string, body, headers });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});

const { createInteraction, resolveInteraction } =
  await import("../../src/sessions/interactions.ts");

beforeEach(() => {
  postedBodies.length = 0;
  fetchFailCount = 0;
  apiDownUntil = 0;
  attempts = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createInteraction", () => {
  it("POSTs to /sessions/interactions with correct body shape", async () => {
    await createInteraction(
      "sess-1",
      "turn-1",
      "tok-abc",
      "user_approval",
      { request: { tool: "bash", args: { cmd: "ls" } } },
      () => "Secret t",
    );
    assert.equal(postedBodies.length, 1);
    const { url, body, headers } = postedBodies[0];
    assert.ok(url.endsWith("/sessions/interactions/"));
    const b = body as any;
    assert.equal(b.session_id, "sess-1");
    assert.equal(b.turn_id, "turn-1");
    assert.equal(b.token, "tok-abc");
    assert.equal(b.kind, "user_approval");
    assert.deepEqual(b.data, {
      request: { tool: "bash", args: { cmd: "ls" } },
    });
    assert.deepEqual(b.flags, { delivered_in_band: true });
    assert.equal(headers["authorization"], "Secret t");
  });

  it("keeps saving the row while the API restarts, then saves it once", async () => {
    // The production loss: the API was recreated seconds after the gate opened, and three quick
    // attempts all landed inside the outage.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    apiDownUntil = Date.now() + 40_000;
    const saved = createInteraction(
      "sess-2", "turn-2", "tok-def", "user_approval", {}, () => "Secret t",
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await saved;
    assert.equal(postedBodies.length, 1);
    assert.equal((postedBodies[0].body as any).token, "tok-def");
    assert.ok(attempts > 3, `expected more than 3 attempts, got ${attempts}`);
  });

  it("gives up without throwing once the records retry budget is spent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    apiDownUntil = Infinity;
    const saved = createInteraction(
      "sess-2", "turn-2", "tok-def", "user_approval", {}, () => "Secret t",
    );
    await vi.advanceTimersByTimeAsync(200_000);
    await assert.doesNotReject(() => saved);
    assert.equal(postedBodies.length, 0);
  });

  it("succeeds after partial failures", async () => {
    fetchFailCount = 2; // first 2 fail, third succeeds
    await createInteraction("sess-3", "turn-3", "tok-ghi", "user_approval", {}, () => "Secret t");
    assert.equal(postedBodies.length, 1);
  });

  it("does not throw when auth returns empty string", async () => {
    await assert.doesNotReject(() =>
      createInteraction("sess-4", "turn-4", "tok-jkl", "user_input", {}, () => ""),
    );
  });
});

describe("resolveInteraction", () => {
  it("POSTs the approval resolution with full-word verdict fields", async () => {
    await resolveInteraction(
      "sess-5",
      "tok-resolution",
      () => "Secret t",
      { verdict: "approved", tool_call_id: "tool-5" },
    );

    assert.equal(postedBodies.length, 1);
    const { url, body } = postedBodies[0];
    assert.ok(url.endsWith("/sessions/interactions/transition"));
    assert.deepEqual(body, {
      session_id: "sess-5",
      token: "tok-resolution",
      status: "resolved",
      resolution: { verdict: "approved", tool_call_id: "tool-5" },
    });
  });

  it("omits resolution when the transition has no verdict", async () => {
    await resolveInteraction("sess-6", "tok-client", () => "Secret t");

    assert.deepEqual(postedBodies[0].body, {
      session_id: "sess-6",
      token: "tok-client",
      status: "resolved",
    });
  });
});
