/**
 * A duplicate `/run` for a turn that is already running must bounce, and leave the live turn alone.
 *
 * ============================================================================================
 * THE BUG THESE PIN
 * ============================================================================================
 *
 * A child session's first turn (started by `start_session`) was running. A second `/run` for the
 * SAME session and the SAME turn id reached the runner about four and a half minutes later. Then:
 *
 *  1. Its first heartbeat was admitted. The platform keys admission by turn id, and the live turn
 *     already held the lock under that id, so `refresh_alive` succeeded.
 *  2. It reached the keepalive pool, found the live environment busy, and was refused there with
 *     "This session is already running a turn. Your message was not sent...".
 *  3. That refusal was persisted as an `error` (with no code, so it read as `error.code: "error"`)
 *     and a `done` record under the shared turn id, so the RUNNING turn showed `failed`. Its
 *     turn-end beat named the same turn id too, so the live turn lost its lock and was killed
 *     mid tool call.
 *
 * The fix bounces the duplicate at the edge, before the heartbeat, the registry, or persistence,
 * and gives the pool's busy backstop the stable `session_turn_in_use` code.
 *
 * Run: pnpm exec vitest run tests/unit/session-duplicate-turn.test.ts
 */
import { afterEach, beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { AgentRunRequest, AgentRunResult } from "../../src/protocol.ts";
import { createAgentServer, type RunAgent } from "../../src/server.ts";
import {
  SESSION_TURN_IN_USE_CODE,
  SESSION_TURN_IN_USE_MESSAGE,
} from "../../src/sessions/admission.ts";
import {
  claimTurnInFlight,
  isTurnInFlight,
  resetTurnsInFlightForTest,
} from "../../src/sessions/turn-inflight.ts";

const TEST_TOKEN = "test-runner-token";
const AUTH = { authorization: `Bearer ${TEST_TOKEN}` };
const INTERNAL_ENV = "AGENTA_API_INTERNAL_URL";

interface Beat {
  session_id?: string;
  turn_id?: string;
  is_running?: boolean;
}

/** A fake platform API that admits every beat, the way the real one admits a turn's own id. */
async function startFakeApi(): Promise<{
  url: string;
  beats: Beat[];
  paths: string[];
  close: () => Promise<void>;
}> {
  const beats: Beat[] = [];
  const paths: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      paths.push(path);
      let body: Record<string, unknown> = {};
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim()) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = {};
        }
      }
      if (path.endsWith("/sessions/streams/heartbeat")) {
        beats.push(body as Beat);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            stream: { id: "11111111-1111-1111-1111-111111111111" },
            replica_id: body.replica_id ?? null,
            is_current_turn: true,
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    beats,
    paths,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startRunner(
  run: RunAgent,
): Promise<{ url: string; close: () => Promise<void> }> {
  process.env.AGENTA_RUNNER_TOKEN = TEST_TOKEN;
  const server: Server = createAgentServer(run);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sessionRequest(
  overrides: Partial<AgentRunRequest> = {},
): Record<string, unknown> {
  return {
    harness: "claude",
    model: "m1",
    sessionId: "session-duplicate-1",
    turnId: "turn-live",
    messages: [{ role: "user", content: "hello" }],
    ...overrides,
  };
}

interface StreamRecord {
  kind: string;
  event?: { type: string; message?: string; code?: string };
  result?: {
    ok: boolean;
    error?: string;
    errorDetail?: { code: string; message: string; retryable: boolean };
  };
}

async function postRun(
  runnerUrl: string,
  body: Record<string, unknown>,
): Promise<StreamRecord[]> {
  const res = await fetch(`${runnerUrl}/run`, {
    method: "POST",
    headers: { accept: "application/x-ndjson", ...AUTH },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as StreamRecord);
}

const previousInternal = process.env[INTERNAL_ENV];
const previousToken = process.env.AGENTA_RUNNER_TOKEN;

beforeEach(() => {
  delete process.env[INTERNAL_ENV];
  resetTurnsInFlightForTest();
});

afterEach(() => {
  if (previousInternal === undefined) delete process.env[INTERNAL_ENV];
  else process.env[INTERNAL_ENV] = previousInternal;
  if (previousToken === undefined) delete process.env.AGENTA_RUNNER_TOKEN;
  else process.env.AGENTA_RUNNER_TOKEN = previousToken;
  resetTurnsInFlightForTest();
});

describe("a duplicate /run for a running turn", () => {
  it("is refused with session_turn_in_use and leaves the live turn running", async () => {
    const api = await startFakeApi();
    process.env[INTERNAL_ENV] = api.url;

    let markLiveRunning!: () => void;
    const liveRunning = new Promise<void>((resolve) => {
      markLiveRunning = resolve;
    });
    let finishLive!: () => void;
    const liveMayFinish = new Promise<void>((resolve) => {
      finishLive = resolve;
    });
    let liveAborted = false;
    const runCalls: string[] = [];
    const runner = await startRunner(
      async (request, _emit, signal): Promise<AgentRunResult> => {
        runCalls.push(request.turnId ?? "missing");
        signal?.addEventListener("abort", () => {
          liveAborted = true;
        });
        markLiveRunning();
        await liveMayFinish;
        return { ok: true, output: "live answer", events: [] };
      },
    );
    try {
      const live = postRun(runner.url, sessionRequest());
      await liveRunning;
      // Let the live turn's own fire-and-forget calls (the stale-interaction sweep) land first.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const beatsBefore = api.beats.length;
      const pathsBefore = api.paths.length;

      const duplicate = await postRun(runner.url, sessionRequest());
      await new Promise((resolve) => setTimeout(resolve, 100));

      // The duplicate is refused with the stable code, so the caller keeps its text.
      const error = duplicate.find(
        (r) => r.kind === "event" && r.event?.type === "error",
      );
      assert.equal(error?.event?.code, SESSION_TURN_IN_USE_CODE);
      const terminal = duplicate.find((r) => r.kind === "result");
      assert.equal(terminal?.result?.ok, false);
      assert.equal(terminal?.result?.error, SESSION_TURN_IN_USE_MESSAGE);
      assert.equal(terminal?.result?.errorDetail?.code, SESSION_TURN_IN_USE_CODE);

      // It touched nothing: no heartbeat (so no turn-end beat that releases the live turn's
      // lock), no record write (so no failure on the live turn), and no second run.
      assert.equal(
        api.beats.length,
        beatsBefore,
        "the duplicate sent a heartbeat under the live turn's id",
      );
      assert.equal(
        api.paths.length,
        pathsBefore,
        `the duplicate called the platform: ${api.paths.slice(pathsBefore).join(", ")}`,
      );
      assert.deepEqual(runCalls, ["turn-live"], "the duplicate reached run()");
      assert.equal(liveAborted, false, "the duplicate aborted the live turn");

      finishLive();
      const liveRecords = await live;
      const liveTerminal = liveRecords.find((r) => r.kind === "result");
      assert.equal(liveTerminal?.result?.ok, true, "the live turn completes normally");
    } finally {
      finishLive();
      await runner.close();
      await api.close();
    }
  });

  it("frees the turn id once the live turn ends, so a later run of it is served", async () => {
    const api = await startFakeApi();
    process.env[INTERNAL_ENV] = api.url;
    const runCalls: string[] = [];
    const runner = await startRunner(async (request): Promise<AgentRunResult> => {
      runCalls.push(request.turnId ?? "missing");
      return { ok: true, output: "ok", events: [] };
    });
    try {
      await postRun(runner.url, sessionRequest());
      assert.equal(isTurnInFlight("session-duplicate-1", "turn-live"), false);
      const second = await postRun(runner.url, sessionRequest());
      assert.equal(second.find((r) => r.kind === "result")?.result?.ok, true);
      assert.deepEqual(runCalls, ["turn-live", "turn-live"]);
    } finally {
      await runner.close();
      await api.close();
    }
  });

  it("does not refuse a different turn of the same session at this edge", async () => {
    // A different turn id is the platform's call (the heartbeat admission), not this guard's.
    const release = claimTurnInFlight("session-duplicate-1", "turn-live");
    assert.ok(release);
    assert.ok(claimTurnInFlight("session-duplicate-1", "turn-other"));
    assert.ok(claimTurnInFlight("session-other", "turn-live"));
    assert.equal(claimTurnInFlight("session-duplicate-1", "turn-live"), undefined);
    release!();
    release!(); // idempotent
    assert.ok(claimTurnInFlight("session-duplicate-1", "turn-live"));
  });
});
