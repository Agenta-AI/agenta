/**
 * Engine-seam tests for the acquireEnvironment / runTurn split (keep-alive slice 1), through
 * `SandboxAgentDeps` with fake sandbox/session handles (no live harness).
 *
 * These pin the properties the split exists for: one acquired environment serves many turns
 * (the second turn does NOT re-acquire), the shared `destroy` is idempotent and runs after a
 * mid-acquire failure, the session-lifetime listeners demux into exactly the ACTIVE turn's
 * sink (between-turns events are dropped by decision, never routed to a dead turn), and the
 * per-turn error boundary matches the pre-split shape (a createOtel throw returns `ok:false`).
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/session-keepalive-engine.test.ts)
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import type { AgentEvent, AgentRunRequest } from "../../src/protocol.ts";
import {
  acquireEnvironment,
  isTurnIndexTaken,
  runTurn,
  type SandboxAgentDeps,
} from "../../src/engines/sandbox_agent.ts";
import { SessionContinuityStore } from "../../src/engines/sandbox_agent/session-continuity.ts";
import { SessionTurnIndexTaken } from "../../src/engines/sandbox_agent/session-continuity-durable.ts";
import { TURN_INDEX_TAKEN_MESSAGE } from "../../src/engines/sandbox_agent/errors.ts";

interface FakeOptions {
  probeError?: Error;
  createOtelError?: Error;
  stopReasons?: string[];
  /** 1-based prompt numbers that throw, as a provider failure does. */
  failingPrompts?: number[];
  /**
   * Deliver one more text chunk this many ms AFTER the prompt resolves, as the SSE stream can
   * when it lags behind the prompt's POST response.
   */
  lateChunkMs?: number;
}

/** One fake otel run per createOtel call, recording which updates it handled. */
interface FakeRun {
  id: number;
  handled: unknown[];
  emitted: AgentEvent[];
  /** How many updates the run had handled when the turn finished it. */
  handledAtFinish?: number;
}

function fakeHarness(options: FakeOptions = {}) {
  const calls = {
    createSessionCount: 0,
    promptCount: 0,
    sandboxDestroyed: 0,
    sandboxDisposed: 0,
    sessionDestroyed: 0,
    permissionReplies: [] as Array<{ id: string; reply: string }>,
    startedTurnIndexes: [] as number[],
    completedTurnIndexes: [] as number[],
    startedTurns: [] as Array<Record<string, unknown>>,
    ledgerRows: new Map<number, { startTime?: string; endTime?: string }>(),
    logs: [] as string[],
    runs: [] as FakeRun[],
  };
  const continuityStore = new SessionContinuityStore();

  // Captured session-lifetime handlers, so tests can fire events/permissions at any moment
  // (during a turn, between turns).
  const captured = {
    onEvent: undefined as ((event: any) => void) | undefined,
    onPermissionRequest: undefined as ((req: any) => void) | undefined,
  };

  const session = {
    id: "session-1",
    agentSessionId: "agent-session-1",
    onEvent(handler: (event: any) => void) {
      captured.onEvent = handler;
    },
    onPermissionRequest(handler: (request: any) => void) {
      captured.onPermissionRequest = handler;
    },
    async respondPermission(id: string, reply: string) {
      calls.permissionReplies.push({ id, reply });
    },
    async prompt(_blocks: any) {
      calls.promptCount += 1;
      if (options.failingPrompts?.includes(calls.promptCount))
        throw new Error("provider refused the turn");
      if (options.lateChunkMs !== undefined) {
        captured.onEvent?.(
          updateEvent({ sessionUpdate: "agent_message_chunk", text: "head" }),
        );
        setTimeout(
          () =>
            captured.onEvent?.(
              updateEvent({ sessionUpdate: "agent_message_chunk", text: " tail" }),
            ),
          options.lateChunkMs,
        );
      }
      return {
        stopReason: options.stopReasons?.[calls.promptCount - 1] ?? "complete",
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };

  const sandbox = {
    async createSession(_opts: any) {
      calls.createSessionCount += 1;
      return session;
    },
    async destroySession(_id: string) {
      calls.sessionDestroyed += 1;
    },
    async destroySandbox() {
      calls.sandboxDestroyed += 1;
    },
    async dispose() {
      calls.sandboxDisposed += 1;
    },
  };

  const makeRun = (): FakeRun & Record<string, any> => {
    const run: FakeRun & Record<string, any> = {
      id: calls.runs.length + 1,
      handled: [],
      emitted: [],
      start() {},
      handleUpdate(update: unknown) {
        run.handled.push(update);
      },
      emitEvent(event: AgentEvent) {
        run.emitted.push(event);
      },
      usage() {
        return { input: 0, output: 0, total: 0, cost: 0 };
      },
      setUsage() {},
      finish() {
        run.handledAtFinish ??= run.handled.length;
        return "assistant output";
      },
      recordError() {},
      output() {
        return "assistant output";
      },
      async flush() {},
      events() {
        return run.emitted;
      },
      settleOpenToolCalls() {},
      traceId() {
        return "0123456789abcdef0123456789abcdef";
      },
    };
    calls.runs.push(run);
    return run;
  };

  const sessionTurnClient: NonNullable<
    SandboxAgentDeps["appendSessionTurn"]
  > = async (_sessionId, _harness, turnIndex, turn) => {
    calls.startedTurnIndexes.push(turnIndex);
    calls.startedTurns.push({ ...turn });
    if (!calls.ledgerRows.has(turnIndex)) {
      calls.ledgerRows.set(turnIndex, { startTime: turn.startTime });
    }
    return true;
  };
  sessionTurnClient.complete = async (_sessionId, turnIndex, turn) => {
    calls.completedTurnIndexes.push(turnIndex);
    const row = calls.ledgerRows.get(turnIndex);
    if (row && !row.endTime) row.endTime = turn.endTime;
  };

  const deps: SandboxAgentDeps = {
    log: (message) => calls.logs.push(message),
    createLocalCwd: (durable?: string) => durable ?? "/tmp/agenta-fake-cwd",
    createDaytonaCwd: (durable?: string) =>
      durable ?? "/home/sandbox/agenta-fake-cwd",
    resolveSkillDirs: () => ({ skills: [], dropped: [], cleanup: () => {} }),
    buildDaemonEnv: () => ({}),
    resolveDaemonBinary: () => "/bin/sandbox-agent",
    buildSandboxProvider: () => ({ provider: true }) as any,
    createPersist: () => ({}) as any,
    startSandboxAgent: (async () => sandbox) as any,
    prepareWorkspace: (async () => ({ cleanup: async () => {} })) as any,
    probeCapabilities: async () => {
      if (options.probeError) throw options.probeError;
      return {
        source: "probed",
        capabilities: {
          mcpTools: true,
          toolCalls: true,
          usage: true,
          streamingDeltas: true,
        },
      } as any;
    },
    applyModel: async (_session, model) => model ?? "resolved-model",
    createOtel: (() => {
      if (options.createOtelError) throw options.createOtelError;
      return makeRun();
    }) as any,
    startToolRelay: (() => ({ stop: async () => {} })) as any,
    localRelayHost: (() => "local-relay-host") as any,
    sandboxRelayHost: (() => "sandbox-relay-host") as any,
    responderFactory: () => ({
      async onPermission() {
        return { kind: "allow" } as const;
      },
      async onClientTool() {
        return { kind: "deny" } as const;
      },
    }),
    sessionContinuityStore: continuityStore,
    hydrateHarnessSessionFromDurable: async () => {},
    appendSessionTurn: sessionTurnClient,
  };

  return { calls, deps, captured };
}

const request: AgentRunRequest = {
  harness: "claude",
  messages: [{ role: "user", content: "hello" }],
};

const continuityRequest: AgentRunRequest = {
  ...request,
  sessionId: "sess-1",
  streamId: "stream-1",
  turnId: "turn-execution-1",
  runContext: {
    trace: {
      trace_id: "0123456789abcdef0123456789abcdef",
      span_id: "a1b2c3d4e5f6a7b8",
    },
  },
  telemetry: {
    exporters: { otlp: { headers: { authorization: "ApiKey abc" } } },
  } as any,
};

function updateEvent(update: Record<string, unknown>) {
  return { payload: { update } };
}

describe("acquireEnvironment / runTurn split", () => {
  it("emits observed environment boundaries around acquisition", async () => {
    const { deps } = fakeHarness();
    const events: AgentEvent[] = [];

    const acquired = await acquireEnvironment(
      request,
      deps,
      undefined,
      undefined,
      (event) => events.push(event),
    );

    assert.equal(acquired.ok, true);
    assert.deepEqual(events, [
      {
        type: "data",
        name: "agent-status",
        data: { phase: "environment_starting" },
        transient: true,
      },
      {
        type: "data",
        name: "agent-status",
        data: { phase: "preparing_workspace" },
        transient: true,
      },
      {
        type: "data",
        name: "agent-status",
        data: { phase: "opening_session" },
        transient: true,
      },
      {
        type: "data",
        name: "agent-status",
        data: { phase: "environment_ready" },
        transient: true,
      },
    ]);
    if (acquired.ok) await acquired.env.destroy();
  });

  it("one acquired environment serves two turns without re-acquiring the session", async () => {
    const { calls, deps } = fakeHarness();

    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;
    assert.equal(
      calls.createSessionCount,
      1,
      "the session is created once, in acquire",
    );

    const r1 = await runTurn(env, request, undefined, undefined, {});
    assert.equal(r1.ok, true);
    const r2 = await runTurn(
      env,
      { harness: "claude", messages: [{ role: "user", content: "again" }] },
      undefined,
      undefined,
      { continuation: true },
    );
    assert.equal(r2.ok, true);

    assert.equal(
      calls.promptCount,
      2,
      "both turns prompted the SAME live session",
    );
    assert.equal(
      calls.createSessionCount,
      1,
      "the second turn did NOT re-acquire",
    );
    assert.equal(
      calls.sandboxDestroyed,
      0,
      "the environment is still alive between turns",
    );

    await env.destroy();
    assert.equal(calls.sandboxDestroyed, 1);
  });

  it("destroy is idempotent: a second destroy is a no-op", async () => {
    const { calls, deps } = fakeHarness();
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    await acquired.env.destroy();
    await acquired.env.destroy();
    assert.equal(
      calls.sandboxDestroyed,
      1,
      "the sandbox is destroyed exactly once",
    );
    assert.equal(calls.sandboxDisposed, 1);
  });

  it("a mid-acquire failure runs the already-registered finalizers (no leak) and returns ok:false", async () => {
    const { calls, deps } = fakeHarness({
      probeError: new Error("probe blew up"),
    });

    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, false);
    if (acquired.ok) return;
    assert.match(acquired.error, /probe blew up/);
    // The sandbox was started before the probe failed, so its finalizer must have torn it down.
    assert.equal(
      calls.sandboxDestroyed,
      1,
      "the partially-acquired sandbox is destroyed",
    );
    assert.equal(calls.sandboxDisposed, 1);
    assert.equal(calls.createSessionCount, 0, "the session was never created");
  });

  it("a createOtel throw returns { ok:false, error } (pre-split error frame), not a raw throw", async () => {
    const { calls, deps } = fakeHarness({
      createOtelError: new Error("otel exploded"),
    });
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    const result = await runTurn(
      acquired.env,
      request,
      undefined,
      undefined,
      {},
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error ?? "", /otel exploded/);
    // The environment is untouched by the failed turn; the caller still owns destroy.
    assert.equal(calls.sandboxDestroyed, 0);
    await acquired.env.destroy();
    assert.equal(calls.sandboxDestroyed, 1);
  });
});

describe("conversation turn indexes", () => {
  it("advances on every completed turn served by the same warm environment", async () => {
    const { calls, deps } = fakeHarness();
    const acquired = await acquireEnvironment(continuityRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    for (let turn = 0; turn < 4; turn += 1) {
      const result = await runTurn(
        acquired.env,
        {
          ...continuityRequest,
          messages: [{ role: "user", content: "turn " + turn }],
        },
        undefined,
        undefined,
        { continuation: turn > 0 },
      );
      assert.equal(result.ok, true);
    }

    assert.deepEqual(calls.startedTurnIndexes, [0, 1, 2, 3]);
    assert.deepEqual(calls.completedTurnIndexes, [0, 1, 2, 3]);
    await acquired.env.destroy();
  });

  it("shares strictly increasing indexes across two environments for one session", async () => {
    const { calls, deps } = fakeHarness({
      stopReasons: ["paused", "complete", "complete", "complete"],
    });
    const first = await acquireEnvironment(continuityRequest, deps);
    const second = await acquireEnvironment(continuityRequest, deps);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;

    const parked = await runTurn(
      first.env,
      continuityRequest,
      undefined,
      undefined,
      {},
    );
    assert.equal(parked.stopReason, "paused");
    await runTurn(second.env, continuityRequest, undefined, undefined, {});
    await runTurn(first.env, continuityRequest, undefined, undefined, {
      continuation: true,
    });
    await runTurn(second.env, continuityRequest, undefined, undefined, {
      continuation: true,
    });

    assert.deepEqual(calls.startedTurnIndexes, [0, 0, 1, 2]);
    assert.deepEqual(calls.completedTurnIndexes, [0, 1, 2]);
    await first.env.destroy();
    await second.env.destroy();
  });

  it("starts a paused turn once across resume and completes that ledger row", async () => {
    const { calls, deps } = fakeHarness({
      stopReasons: ["paused", "complete"],
    });
    const acquired = await acquireEnvironment(continuityRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    const parked = await runTurn(
      acquired.env,
      continuityRequest,
      undefined,
      undefined,
      {},
    );
    assert.equal(parked.stopReason, "paused");
    assert.deepEqual(calls.startedTurnIndexes, [0]);
    assert.deepEqual(calls.completedTurnIndexes, []);
    assert.equal(calls.ledgerRows.size, 1);
    assert.equal(typeof calls.startedTurns[0]["startTime"], "string");
    assert.equal(calls.startedTurns[0]["traceId"], "0123456789abcdef0123456789abcdef");
    assert.equal(calls.startedTurns[0]["spanId"], "a1b2c3d4e5f6a7b8");
    assert.equal(calls.startedTurns[0]["turnId"], "turn-execution-1");

    const resumed = await runTurn(
      acquired.env,
      continuityRequest,
      undefined,
      undefined,
      { continuation: true },
    );
    assert.equal(resumed.ok, true);
    assert.deepEqual(calls.startedTurnIndexes, [0, 0]);
    assert.deepEqual(calls.completedTurnIndexes, [0]);
    assert.equal(calls.ledgerRows.size, 1);
    assert.equal(typeof calls.ledgerRows.get(0)?.endTime, "string");
    await acquired.env.destroy();
  });
});

describe("turn-start write conflict (409)", () => {
  /** A ledger whose every start row already exists, as when another runner wrote it. */
  const takenLedger = (calls: {
    startedTurnIndexes: number[];
    completedTurnIndexes: number[];
  }) => {
    const client: NonNullable<SandboxAgentDeps["appendSessionTurn"]> = async (
      sessionId,
      _harness,
      turnIndex,
    ) => {
      calls.startedTurnIndexes.push(turnIndex);
      throw new SessionTurnIndexTaken(sessionId, turnIndex);
    };
    client.complete = async (_sessionId, turnIndex) => {
      calls.completedTurnIndexes.push(turnIndex);
    };
    return client;
  };

  it("a fresh prompt ends with the named error before the prompt is sent", async () => {
    const { calls, deps } = fakeHarness();
    deps.appendSessionTurn = takenLedger(calls);
    const acquired = await acquireEnvironment(continuityRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    const result = await runTurn(
      acquired.env,
      continuityRequest,
      undefined,
      undefined,
      { continuation: true },
    );

    assert.equal(result.ok, false);
    assert.equal(result.error, TURN_INDEX_TAKEN_MESSAGE);
    assert.equal(result.errorDetail?.code, "turn_index_taken");
    assert.equal(result.errorDetail?.retryable, true);
    assert.equal(isTurnIndexTaken(result), true);
    assert.equal(calls.promptCount, 0, "a stale prompt must never reach the harness");
    assert.deepEqual(
      calls.completedTurnIndexes,
      [],
      "the other runner's row is never completed from here",
    );
    assert.ok(
      calls.logs.some((line) =>
        line.includes("already written by another runner"),
      ),
      "the conflict is logged as an error",
    );
    await acquired.env.destroy();
  });

  it("an approval resume's 409 is silent and the turn runs", async () => {
    const { calls, deps } = fakeHarness();
    deps.appendSessionTurn = takenLedger(calls);
    const acquired = await acquireEnvironment(continuityRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    const result = await runTurn(
      acquired.env,
      continuityRequest,
      undefined,
      undefined,
      { continuation: true, settleApprovalsThenPrompt: { decisions: [] } },
    );

    assert.equal(result.ok, true);
    assert.equal(calls.promptCount, 1);
    assert.deepEqual(calls.startedTurnIndexes, [0]);
    assert.ok(
      !calls.logs.some((line) => line.includes("another runner")),
      "a resume's duplicate start is expected, so nothing is logged",
    );
    await acquired.env.destroy();
  });

  it("a finished turn that recorded nothing still spends its index", async () => {
    // A harness with no native session id records no resume point. The next fresh prompt on the
    // same warm environment must still take a new index, or its start write would be refused.
    const { calls, deps } = fakeHarness();
    const acquired = await acquireEnvironment(continuityRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    (acquired.env.session as { agentSessionId?: string }).agentSessionId =
      undefined;

    await runTurn(acquired.env, continuityRequest, undefined, undefined, {});
    await runTurn(acquired.env, continuityRequest, undefined, undefined, {
      continuation: true,
    });

    assert.deepEqual(calls.startedTurnIndexes, [0, 1]);
    await acquired.env.destroy();
  });

  it("a failed turn whose row was written spends its index", async () => {
    const { calls, deps } = fakeHarness({ failingPrompts: [1] });
    const acquired = await acquireEnvironment(continuityRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    const failed = await runTurn(
      acquired.env,
      continuityRequest,
      undefined,
      undefined,
      {},
    );
    assert.equal(failed.ok, false);
    assert.equal(failed.stopReason, undefined, "a failure, not a pause");
    const next = await runTurn(
      acquired.env,
      continuityRequest,
      undefined,
      undefined,
      { continuation: true },
    );

    assert.equal(next.ok, true);
    assert.deepEqual(calls.startedTurnIndexes, [0, 1]);
    assert.deepEqual(calls.completedTurnIndexes, [1], "the failed row stays open");
    await acquired.env.destroy();
  });
});

describe("trailing updates after the prompt response", () => {
  it("a text chunk that lands after the prompt resolves still reaches the turn before it finishes", async () => {
    const { calls, deps } = fakeHarness({
      stopReasons: ["end_turn"],
      lateChunkMs: 50,
    });
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const result = await runTurn(acquired.env, request, undefined, undefined, {});
    assert.equal(result.ok, true);
    const run = calls.runs[0];
    assert.deepEqual(
      run.handled.map((u: any) => u.text),
      ["head", " tail"],
      "both chunks reached the turn's run",
    );
    assert.equal(
      run.handledAtFinish,
      2,
      "the run was finished only after the late chunk arrived",
    );
    await acquired.env.destroy();
  });
});

describe("session-lifetime listener demux (currentTurn swap)", () => {
  it("turns a Codex synthetic MCP startup diagnostic into a notice, never a tool call", async () => {
    const { calls, deps, captured } = fakeHarness();
    const codexRequest: AgentRunRequest = { ...request, harness: "codex" };
    const acquired = await acquireEnvironment(codexRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    await runTurn(acquired.env, codexRequest);
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "mcp_startup.mock-mcp",
        kind: "other",
        title: "mcp__mock-mcp__startup",
        status: "failed",
      }),
    );

    assert.deepEqual(calls.runs[0].handled, []);
    assert.deepEqual(acquired.env.lastTurnToolCallIds, []);
    // The frame is Codex's own verdict on a server that never started, so it survives as the
    // typed notice even though it never becomes a tool call.
    assert.deepEqual(calls.runs[0].emitted, [
      {
        type: "mcp_server_failed",
        serverName: "mock-mcp",
        reasonCode: "harness_startup_failed",
        message: "MCP server mock-mcp failed to connect: harness_startup_failed",
      },
    ]);
    assert.ok(
      calls.logs.some((line) =>
        line.includes("[mcp] warn: server 'mock-mcp' failed its handshake"),
      ),
    );
    await acquired.env.destroy();
  });

  it("each turn's sink sees only its own events; between-turns events are dropped by decision", async () => {
    const { calls, deps, captured } = fakeHarness();
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;
    assert.ok(
      captured.onEvent,
      "the session-lifetime listener attached once, in acquire",
    );

    // Turn 1: an event fired during the turn routes to turn 1's otel run.
    const r1 = await runTurn(env, request, undefined, undefined, {});
    assert.equal(r1.ok, true);
    // runTurn leaves the sink set (the dispatch clears it); fire while turn 1 is still current.
    captured.onEvent!(
      updateEvent({ sessionUpdate: "agent_message_chunk", text: "one" }),
    );
    const run1 = calls.runs[0];
    assert.equal(run1.handled.length, 1, "turn 1's run received its event");

    // The dispatch ends the turn: clear the sink. A stray event now hits the between-turns
    // handler (log + drop), never a dead turn's closures.
    env.clearTurn();
    captured.onEvent!(
      updateEvent({ sessionUpdate: "agent_message_chunk", text: "stray" }),
    );
    assert.equal(
      run1.handled.length,
      1,
      "the dead turn's run received NOTHING new",
    );
    assert.ok(
      calls.logs.some((l) => l.includes("between-turns event dropped")),
      "the between-turns handler logged the deliberate drop",
    );

    // Turn 2: a fresh sink; its events route to turn 2's run only.
    const r2 = await runTurn(
      env,
      { harness: "claude", messages: [{ role: "user", content: "again" }] },
      undefined,
      undefined,
      { continuation: true },
    );
    assert.equal(r2.ok, true);
    captured.onEvent!(
      updateEvent({ sessionUpdate: "agent_message_chunk", text: "two" }),
    );
    const run2 = calls.runs[1];
    assert.equal(run2.handled.length, 1, "turn 2's run received its event");
    assert.equal(
      run1.handled.length,
      1,
      "turn 1's run still received nothing new",
    );

    await env.destroy();
  });

  it("a between-turns permission request is cancelled by policy, not routed to a dead turn", async () => {
    const { calls, deps, captured } = fakeHarness();
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    await runTurn(env, request, undefined, undefined, {});
    env.clearTurn();

    captured.onPermissionRequest!({ id: "perm-stray" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      calls.permissionReplies,
      [{ id: "perm-stray", reply: "reject" }],
      "the stray gate is cancelled by policy (slice 2 will park instead)",
    );
    assert.ok(
      calls.logs.some((l) => l.includes("between-turns permission request")),
      "the deliberate cancel is logged",
    );

    await env.destroy();
  });

  it("records the turn's emitted tool-call ids (unique, in order) on env.lastTurnToolCallIds", async () => {
    const { deps, captured } = fakeHarness();
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    await runTurn(env, request, undefined, undefined, {});
    // Fire tool_call frames while the turn is current (the fake prompt fires none itself).
    captured.onEvent!(
      updateEvent({ sessionUpdate: "tool_call", toolCallId: "tc-1" }),
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-1",
        status: "completed",
      }),
    );
    captured.onEvent!(
      updateEvent({ sessionUpdate: "tool_call", toolCallId: "tc-2" }),
    );
    captured.onEvent!(
      updateEvent({ sessionUpdate: "tool_call", toolCallId: "tc-2" }),
    );
    assert.deepEqual(
      env.lastTurnToolCallIds,
      ["tc-1", "tc-2"],
      "unique tool_call ids in first-seen order (updates and repeats do not duplicate)",
    );

    // The next turn resets the record.
    await runTurn(
      env,
      { harness: "claude", messages: [{ role: "user", content: "again" }] },
      undefined,
      undefined,
      { continuation: true },
    );
    assert.deepEqual(env.lastTurnToolCallIds, [], "reset at turn start");

    await env.destroy();
  });
});
