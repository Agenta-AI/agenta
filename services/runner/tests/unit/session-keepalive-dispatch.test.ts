/**
 * Unit tests for the keep-alive dispatch (`runWithKeepalive`) via a fake engine seam.
 *
 * The dispatch owns the pool policy: continue a live environment on a validated hit, otherwise
 * evict as needed and run the cold path. These tests inject a fake `KeepaliveEngine` (no live
 * harness) and a real `SessionPool`, so they exercise the real orchestration + pool.
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/session-keepalive-dispatch.test.ts)
 */
import { turnLogUnmoved } from "../utils/turn-log.ts";
import { driveSigns } from "../utils/drive-sign.ts";
import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";

// What `commitApplied` accepts: a lifecycle action's RESULT, both halves together.
type AppliedCommit = Parameters<AppliedState["commitApplied"]>[0];

import type {
  AgentEvent,
  AgentRunRequest,
  AgentRunResult,
  EmitEvent,
} from "../../src/protocol.ts";
import {
  resolveKeepaliveDispatch,
  resolveKeepaliveProvider,
  runWithKeepalive,
  type KeepaliveContext,
  type KeepaliveEngine,
} from "../../src/server.ts";
import {
  WARM_SESSION_UNCONFIRMED_MESSAGE,
  type LatestTurnIndexRead,
} from "../../src/lifecycle/session-coordinator.ts";
import { TURN_INDEX_TAKEN_MESSAGE } from "../../src/engines/sandbox_agent/errors.ts";
import { SessionPool } from "../../src/engines/sandbox_agent/session-pool.ts";
import { USER_STOP_ABORT_REASON } from "../../src/sessions/stop-signal.ts";
import {
  configFingerprint,
  mountExpiryMs,
  MOUNT_LEASE_SKEW_MS,
  type InstalledMountExpiries,
  type KeepaliveConfig,
} from "../../src/engines/sandbox_agent/session-identity.ts";
import {
  appliedStateForRequest,
  AppliedState,
  type AppliedEnvironmentState,
} from "../../src/engines/sandbox_agent/applied-state.ts";
import { TOTAL_DEADLINE_ENV } from "../../src/engines/sandbox_agent/run-limits.ts";
import type { MountCredentials } from "../../src/engines/sandbox_agent/mount.ts";
import type { SessionEnvironment } from "../../src/engines/sandbox_agent.ts";
import { captureStderr } from "../utils/capture-stderr.ts";

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

interface EngineOptions {
  mountProjectId?: string | null; // null => the signed mount carries no project id
  signReturnsNull?: boolean; // resolveKeepaliveMount resolves null (no mount at all)
  mountExpiresAt?: string;
  /** Per-sign expiry (by 0-based `resolveKeepaliveMount` call index), else `mountExpiresAt`. A
   *  warm dispatch signs credentials no running daemon ever receives, so the two diverge. */
  mountExpiresAtSequence?: Array<string | undefined>;
  /** The agent mount's installed expiry, stamped beside the session cwd's at acquire. */
  agentMountExpiresAt?: string;
  /** Per-call runTurn results (by 0-based call index); default ok/complete. */
  turnResults?: AgentRunResult[];
  /** Per-call emitted tool-call ids the fake runTurn records on the env (by call index). */
  turnToolCallIds?: string[][];
  /** Per-call: when true, the fake runTurn streams one event through `emit` before returning
   *  its result (models a live turn that reached the client before failing). */
  turnEmits?: boolean[];
  onParkedLive?: boolean;
}

interface FakeEnv {
  id: number;
  /** The environment owns what it applied (lifecycle migration, step 2). The pool reads it. */
  readonly appliedState: AppliedEnvironmentState;
  commitApplied: (result: AppliedCommit) => void;
  destroyed: number;
  turnsCleared: number;
  lastTurnToolCallIds: string[];
  parkedApprovals: Map<string, unknown>;
  approvalGateCount: number;
  nonParkablePauseCount: number;
  /** Stamped at acquire from the credentials this env "mounted", as the real helpers do. */
  installedMountExpiries: InstalledMountExpiries;
  clearTurn: () => void;
  /** Replaceable body so a test can slow the teardown down; `destroy` stays a stable closure. */
  destroyImpl: () => Promise<void>;
  destroy: (opts?: { reason?: string }) => Promise<void>;
  /** The teardown reason of every destroy, which decides whether the sandbox parks or deletes. */
  destroyReasons: Array<string | undefined>;
  /** The turn index the env last ran; unset unless a test models the turn log. */
  continuityTurnIndex?: number;
}

function makeEngine(options: EngineOptions = {}) {
  const calls = {
    resolveMount: 0,
    acquire: 0,
    cold: 0,
    coldPresigned: [] as Array<MountCredentials | null | undefined>,
    turns: [] as Array<{
      env: FakeEnv;
      continuation: boolean;
    }>,
    acquiredEnvs: [] as FakeEnv[],
    parkedLive: [] as FakeEnv[],
  };

  let nextEnvId = 1;
  // The fake acquire seeds applied state from the acquiring request, exactly as the real
  // `prepareEnvironmentSetup` does. Without it the pool would have nothing to read.
  const makeEnv = (request: AgentRunRequest): FakeEnv => {
    const applied = appliedStateForRequest(request);
    const env: FakeEnv = {
      id: nextEnvId++,
      get appliedState() {
        return applied.appliedState;
      },
      commitApplied: (result) => applied.commitApplied(result),
      destroyed: 0,
      turnsCleared: 0,
      lastTurnToolCallIds: [],
      parkedApprovals: new Map(),
      approvalGateCount: 0,
      nonParkablePauseCount: 0,
      installedMountExpiries: {},
      clearTurn: () => {
        env.turnsCleared += 1;
      },
      destroyImpl: async () => {
        env.destroyed += 1;
      },
      // Stable closure delegating to the replaceable body — the pool captures `destroy` at
      // park time, so a test that swaps `destroyImpl` later still takes effect.
      destroy: (opts) => {
        env.destroyReasons.push(opts?.reason);
        return env.destroyImpl();
      },
      destroyReasons: [],
    };
    return env;
  };

  const signedMount = (
    expiresAt: string | undefined = options.mountExpiresAt,
  ): MountCredentials => ({
    region: "us-east-1",
    bucket: "b",
    prefix: "mounts/proj/mount",
    accessKey: "AK",
    secretKey: "SK",
    expiresAt,
    projectId:
      options.mountProjectId === null
        ? undefined
        : (options.mountProjectId ?? "proj-1"),
  });

  const runOneTurn = async (
    env: FakeEnv,
    continuation: boolean,
    emit: EmitEvent | undefined,
  ): Promise<AgentRunResult> => {
    const idx = calls.turns.length;
    calls.turns.push({ env, continuation });
    env.lastTurnToolCallIds = options.turnToolCallIds?.[idx] ?? [];
    if (options.turnEmits?.[idx])
      emit?.({ type: "message_delta", id: "d1", delta: "partial" });
    return (
      options.turnResults?.[idx] ?? {
        ok: true,
        output: "ok",
        stopReason: "complete",
      }
    );
  };

  const engine: KeepaliveEngine = {
    async resolveKeepaliveMount(_request) {
      const idx = calls.resolveMount;
      calls.resolveMount += 1;
      if (options.signReturnsNull) return null;
      return signedMount(
        options.mountExpiresAtSequence?.[idx] ?? options.mountExpiresAt,
      );
    },
    async acquireEnvironment(request, _signal, presigned) {
      calls.acquire += 1;
      const env = makeEnv(request);
      // The real mount helpers stamp the expiry of the credentials the daemon received; a
      // mount-less acquire leaves the entry unset (no lease at all).
      const cwd = mountExpiryMs(presigned?.expiresAt);
      if (cwd !== undefined) env.installedMountExpiries.cwd = cwd;
      const agent = mountExpiryMs(options.agentMountExpiresAt);
      if (agent !== undefined) env.installedMountExpiries.drives = { "/w-agent": agent };
      calls.acquiredEnvs.push(env);
      return { ok: true, env: env as unknown as SessionEnvironment };
    },
    async runTurn(env, _request, emit, _signal, opts) {
      return runOneTurn(env as unknown as FakeEnv, !!opts.continuation, emit);
    },
    readLatestTurnIndex: turnLogUnmoved,
    signDrive: driveSigns,
    async runCold(_request, _emit, _signal, presignedMount) {
      calls.cold += 1;
      calls.coldPresigned.push(presignedMount);
      return { ok: true, output: "cold", stopReason: "complete" };
    },
    ...(options.onParkedLive
      ? {
          async onParkedLive(env: SessionEnvironment) {
            calls.parkedLive.push(env as unknown as FakeEnv);
          },
        }
      : {}),
  };

  return { engine, calls };
}

function makeCtx(
  engine: KeepaliveEngine,
  overrides: Partial<KeepaliveConfig> = {},
  clientGone?: () => boolean,
) {
  const config: KeepaliveConfig = {
    enabled: true,
    ttlMs: 60_000,
    approvalTtlMs: 600_000,
    poolMax: 8,
    ...overrides,
  };
  const pool = new SessionPool<SessionEnvironment>(
    { poolMax: config.poolMax },
    () => {},
  );
  return { engine, pool, config, clientGone } satisfies KeepaliveContext;
}

const auth = {
  telemetry: {
    exporters: { otlp: { headers: { authorization: "ApiKey run" } } },
  },
};

function turn1(sessionId = "s1"): AgentRunRequest {
  return {
    harness: "claude",
    model: "m1",
    sessionId,
    ...auth,
    messages: [{ role: "user", content: "hello" }],
  };
}

// A plain continuation: turn-1 conversation + an (empty) assistant turn + a new user message.
function turn2(
  sessionId = "s1",
  overrides: Partial<AgentRunRequest> = {},
): AgentRunRequest {
  return {
    harness: "claude",
    model: "m1",
    sessionId,
    ...auth,
    messages: [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
      { role: "user", content: "more" },
    ],
    ...overrides,
  };
}

describe("runWithKeepalive: park + hit", () => {
  it("mints an execution turnId when the request omits one, before the engine runs", async () => {
    const made = makeEngine({});
    const seen: Array<string | undefined> = [];
    const inner = made.engine.runTurn;
    made.engine.runTurn = async (env, req, emit, signal, opts) => {
      seen.push(req.turnId);
      return inner(env, req, emit, signal, opts);
    };
    const req = turn1("turnid-session");
    delete (req as Record<string, unknown>)["turnId"];
    await runWithKeepalive(req, undefined, undefined, makeCtx(made.engine));
    assert.equal(seen.length, 1);
    // The ledger append and interaction rows read request.turnId; a run without one would
    // write NULL execution ids (the live-verification defect this pins).
    assert.ok(typeof seen[0] === "string" && seen[0].length > 0);
  });

  it("hands the engine a Claude model without its anthropic/ prefix", async () => {
    // A gateway run passes the model to Claude Code through ANTHROPIC_MODEL, which Claude sends
    // to the endpoint verbatim, so the bare id has to be in place before the engine reads it.
    const made = makeEngine({});
    const seen: Array<string | undefined> = [];
    const inner = made.engine.runTurn;
    made.engine.runTurn = async (env, req, emit, signal, opts) => {
      seen.push(req.model);
      return inner(env, req, emit, signal, opts);
    };
    await runWithKeepalive(
      { ...turn1("prefixed-model-session"), model: "anthropic/claude-opus-5-5" },
      undefined,
      undefined,
      makeCtx(made.engine),
    );
    assert.deepEqual(seen, ["claude-opus-5-5"]);
  });

  it("calls the live-park hook once for Daytona, never for local", async () => {
    const daytona = makeEngine({ onParkedLive: true });
    const daytonaContext = makeCtx(daytona.engine);
    await runWithKeepalive(
      { ...turn1("daytona-session"), sandbox: "daytona" },
      undefined,
      undefined,
      daytonaContext,
    );
    assert.equal(daytona.calls.parkedLive.length, 1);

    const local = makeEngine({ onParkedLive: true });
    await runWithKeepalive(
      { ...turn1("local-session"), sandbox: "local" },
      undefined,
      undefined,
      makeCtx(local.engine),
    );
    assert.equal(local.calls.parkedLive.length, 0);
  });

  it("a failing live-park hook does not fail the parked turn", async () => {
    const daytona = makeEngine({ onParkedLive: true });
    daytona.engine.onParkedLive = async () => {
      throw new Error("activity refresh boom");
    };

    const result = await runWithKeepalive(
      { ...turn1("daytona-hook-throw"), sandbox: "daytona" },
      undefined,
      undefined,
      makeCtx(daytona.engine),
    );

    assert.equal(result.ok, true, "the session is already parked; the hook is best-effort");
  });

  it("does not call the live-park hook when Daytona park overflows", async () => {
    const { engine, calls } = makeEngine({ onParkedLive: true });
    const config: KeepaliveConfig = {
      enabled: true,
      ttlMs: 60_000,
      approvalTtlMs: 60_000,
      poolMax: 1,
    };
    const pool = new SessionPool<SessionEnvironment>(
      { poolMax: 1 },
      () => {},
      { strictCapacity: true },
    );
    const context = { engine, pool, config };
    await runWithKeepalive(
      { ...turn1("occupied"), sandbox: "daytona" },
      undefined,
      undefined,
      context,
    );
    pool.checkoutIdle("proj-1:occupied");
    calls.parkedLive.length = 0;

    await runWithKeepalive(
      { ...turn1("overflow"), sandbox: "daytona" },
      undefined,
      undefined,
      context,
    );

    assert.equal(calls.parkedLive.length, 0);
    assert.equal(calls.acquiredEnvs[1].destroyed, 1);
  });

  it("parks after a cold miss and continues the SAME env on the next turn (no re-acquire)", async () => {
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);

    const r1 = await runWithKeepalive(turn1(), undefined, undefined, ctx);
    assert.equal(r1.ok, true);
    assert.equal(calls.acquire, 1, "cold miss acquires once");
    assert.equal(calls.turns[0].continuation, false, "cold turn replays");
    assert.equal(ctx.pool.size(), 1, "the successful turn parked");

    const r2 = await runWithKeepalive(turn2(), undefined, undefined, ctx);
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "the continuation does NOT re-acquire");
    assert.equal(calls.turns.length, 2);
    assert.equal(
      calls.turns[1].continuation,
      true,
      "the continuation sends only the new text",
    );
    assert.equal(
      calls.turns[1].env,
      calls.turns[0].env,
      "the second turn runs on the same live environment",
    );
    assert.equal(
      calls.acquiredEnvs[0].destroyed,
      0,
      "the live env is kept alive, not destroyed",
    );
    assert.equal(ctx.pool.size(), 1, "re-parked for the next turn");
  });

  it("a tool-using turn parks and the FE's next request (assistant tool parts kept) HITS live", async () => {
    // The FE keeps an assistant turn iff it has an answer part; tool parts count, so a
    // tool-calling turn's ids ALWAYS come back in the next request. The park folds the emitted
    // ids into the expected fingerprint, so this — the feature's main audience — continues live.
    const { engine, calls } = makeEngine({
      turnToolCallIds: [["tc-1", "tc-2"]],
    });
    const ctx = makeCtx(engine);

    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    assert.equal(ctx.pool.size(), 1, "the tool-using turn parked");

    // The next request as the FE would send it: the assistant turn carries the tool parts
    // (each folding to a tool_call + tool_result block pair sharing the id) plus text.
    const next = turn2("s1", {
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-1", toolName: "read" },
            { type: "tool_result", toolCallId: "tc-1", output: "a" },
            { type: "tool_call", toolCallId: "tc-2", toolName: "edit" },
            { type: "tool_result", toolCallId: "tc-2", output: "b" },
            { type: "text", text: "done" },
          ],
        },
        { role: "user", content: "more" },
      ],
    });
    const r2 = await runWithKeepalive(next, undefined, undefined, ctx);
    assert.equal(r2.ok, true);
    assert.equal(
      calls.acquire,
      1,
      "the tool-turn continuation did NOT re-acquire",
    );
    assert.equal(calls.turns[1].continuation, true, "continued live");
    assert.equal(calls.turns[1].env, calls.turns[0].env);
  });

  it("an emitted-id mismatch (history edited or ids diverged) still evicts to cold", async () => {
    const { engine, calls } = makeEngine({
      turnToolCallIds: [["tc-1", "tc-2"]],
    });
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];

    const next = turn2("s1", {
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-1", toolName: "read" },
            { type: "tool_call", toolCallId: "tc-DIFFERENT", toolName: "edit" },
          ],
        },
        { role: "user", content: "more" },
      ],
    });
    const r2 = await runWithKeepalive(next, undefined, undefined, ctx);
    assert.equal(r2.ok, true);
    assert.equal(env1.destroyed, 1, "the mismatched live env is destroyed");
    assert.equal(calls.acquire, 2, "cold-started a fresh env");
  });

  it("a fully empty assistant turn pruned by the FE still hits (no ids, no text)", async () => {
    // The park predicted no ids (the turn emitted none); the FE prunes the answer-less
    // assistant turn, so the next request carries neither text nor ids for it. Deterministic hit.
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);

    const prunedNext = turn2("s1", {
      messages: [
        { role: "user", content: "hello" },
        { role: "user", content: "more" },
      ],
    });
    const r2 = await runWithKeepalive(prunedNext, undefined, undefined, ctx);
    assert.equal(r2.ok, true);
    assert.equal(
      calls.acquire,
      1,
      "the pruned continuation did NOT re-acquire",
    );
    assert.equal(calls.turns[1].continuation, true);
  });

  it("a different session id misses and cold-starts a separate env", async () => {
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);

    await runWithKeepalive(turn1("sA"), undefined, undefined, ctx);
    await runWithKeepalive(turn2("sB"), undefined, undefined, ctx);

    assert.equal(calls.acquire, 2, "different session ids each cold-start");
    assert.equal(
      calls.turns.every((t) => t.continuation === false),
      true,
    );
    assert.equal(ctx.pool.size(), 2);
  });
});

describe("runWithKeepalive: validation mismatches degrade to cold", () => {
  async function parkThen(
    second: AgentRunRequest,
    engineOpts: EngineOptions = {},
  ) {
    const { engine, calls } = makeEngine(engineOpts);
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    await runWithKeepalive(second, undefined, undefined, ctx);
    await flush();
    return { calls, ctx, env1 };
  }

  it("config fingerprint mismatch evicts the live env and cold-starts", async () => {
    const { calls, env1 } = await parkThen(turn2("s1", { model: "m2" }));
    assert.equal(env1.destroyed, 1, "the mismatched live env is destroyed");
    assert.equal(calls.acquire, 2, "cold-started a fresh env");
  });

  it("history fingerprint mismatch (edited history) evicts to cold", async () => {
    const edited = turn2("s1", {
      messages: [
        { role: "user", content: "HELLO EDITED" },
        { role: "assistant", content: "hi" },
        { role: "user", content: "more" },
      ],
    });
    const { calls, env1 } = await parkThen(edited);
    assert.equal(env1.destroyed, 1);
    assert.equal(calls.acquire, 2);
  });

  it("a last-message-only turn 2 keeps the warm session (no history to compare)", async () => {
    // The flag-on frontend sends ONLY the trailing user message, so `priorConversation` is
    // empty and its fingerprint can never match what turn 1 stored. Comparing anyway evicted
    // every conversation to cold on every turn.
    const minimal = turn2("s1", { messages: [{ role: "user", content: "more" }] });
    const { calls, env1 } = await parkThen(minimal);
    assert.equal(env1.destroyed, 0, "the warm env must survive a minimal-history turn");
    assert.equal(calls.acquire, 1, "no cold re-acquire");
  });

  it("credential-epoch expiry evicts to cold", async () => {
    // The parked mount expiry is in the past, so the next turn's epoch check fails.
    const { calls, env1 } = await parkThen(turn2(), {
      mountExpiresAt: "2000-01-01T00:00:00.000Z",
    });
    assert.equal(env1.destroyed, 1, "expired-credential session is destroyed");
    assert.equal(calls.acquire, 2);
  });

  it("a changed secret value evicts to cold (same config, same history)", async () => {
    const withSecret = turn2("s1", {
      modelConnection: {
        provider: "anthropic",
        deployment: "direct",
        endpoint: { baseUrl: "https://api.anthropic.com" },
        credentialMode: "env",
        credentials: [
          {
            binding: { kind: "environment", name: "ANTHROPIC_API_KEY" },
            value: "rotated",
            usage: "opaque_http",
          },
        ],
      },
    });
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    // Turn 1 with the original secret.
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    await runWithKeepalive(withSecret, undefined, undefined, ctx);
    await flush();
    assert.equal(
      env1.destroyed,
      1,
      "a rotated secret invalidates the parked epoch",
    );
    assert.equal(calls.acquire, 2);
  });

  it("an approval-reply tail (not a fresh user message) stays cold", async () => {
    const approvalTail = turn2("s1", {
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
        {
          role: "user",
          content: [
            { type: "text", text: "ok" },
            {
              type: "tool_result",
              toolCallId: "tc-1",
              output: { approved: true },
            },
          ],
        },
      ],
    });
    const { calls, env1 } = await parkThen(approvalTail);
    assert.equal(env1.destroyed, 1);
    assert.equal(calls.acquire, 2);
  });
});

describe("runWithKeepalive: never-park rules", () => {
  it("no mount at all => never parks; runs cold with the null sign threaded (no re-sign)", async () => {
    const { engine, calls } = makeEngine({ signReturnsNull: true });
    const ctx = makeCtx(engine);
    const r = await runWithKeepalive(turn1(), undefined, undefined, ctx);
    assert.equal(r.output, "cold");
    assert.equal(calls.resolveMount, 1, "signed exactly once");
    assert.equal(calls.cold, 1);
    assert.equal(
      calls.coldPresigned[0],
      null,
      "the null sign result is threaded so the cold acquire does not sign again",
    );
    assert.equal(calls.acquire, 0);
    assert.equal(ctx.pool.size(), 0, "nothing parked without a safe key");
  });

  it("no mount but a run-context project scope => the turn parks mount-less (never fails)", async () => {
    // resolveKeepaliveMount legitimately returns null (store unconfigured / 503) while the
    // request carries the service-stamped runContext.project.id, so poolKeyFor still yields a
    // key. Regression (F5 review B1): the dispatch used to dereference the null mount
    // (`signed!`.expiresAt) and throw, FAILING the turn — but a keep-alive gap may only ever
    // cost a cold restart, never a failed turn. Mount-less parking is the design-correct
    // behavior: the epoch just has no mount expiry and the acquire runs on an ephemeral cwd.
    const { engine, calls } = makeEngine({ signReturnsNull: true });
    const ctx = makeCtx(engine);
    const req: AgentRunRequest = {
      ...turn1(),
      runContext: { project: { id: "proj-rc" } },
    };
    const r = await runWithKeepalive(req, undefined, undefined, ctx);
    assert.equal(r.ok, true, "the turn must not fail on a missing mount");
    assert.equal(r.output, "ok", "ran via the park path, not runCold");
    assert.equal(calls.resolveMount, 1, "signed exactly once");
    assert.equal(calls.cold, 0, "not the cold never-park path");
    assert.equal(calls.acquire, 1, "acquired through the park path");
    assert.equal(ctx.pool.size(), 1, "the session parked without a mount");
    assert.ok(
      ctx.pool.get("proj-rc:s1"),
      "the pool key scope is the run-context project id",
    );
    assert.equal(
      ctx.pool.get("proj-rc:s1")!.credentialEpoch.mountExpiresAtMs,
      undefined,
      "no installed mount means no lease, and no lease bounds nothing",
    );
  });

  it("a mount without a project id => never parks; the presigned creds are threaded (single sign)", async () => {
    const { engine, calls } = makeEngine({ mountProjectId: null });
    const ctx = makeCtx(engine);
    const r = await runWithKeepalive(turn1(), undefined, undefined, ctx);
    assert.equal(r.output, "cold");
    assert.equal(calls.resolveMount, 1, "signed exactly once");
    assert.equal(calls.cold, 1);
    assert.ok(
      calls.coldPresigned[0],
      "the signed creds are threaded into the cold path",
    );
    assert.equal(calls.coldPresigned[0]?.accessKey, "AK");
    assert.equal(ctx.pool.size(), 0);
  });

  it("a request without a session id runs cold, never parks", async () => {
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    await runWithKeepalive(
      { ...turn1(), sessionId: undefined },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(calls.cold, 1);
    assert.equal(
      calls.resolveMount,
      0,
      "eligibility is checked before signing",
    );
    assert.equal(
      calls.coldPresigned[0],
      undefined,
      "no up-front sign happened, so the cold acquire signs itself (still once)",
    );
    assert.equal(ctx.pool.size(), 0);
  });

  it("a Daytona provider pool can park a Daytona request", async () => {
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    await runWithKeepalive(
      { ...turn1(), sandbox: "daytona" },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(calls.cold, 0);
    assert.equal(ctx.pool.size(), 1);
  });

  it("resolves local and Daytona pools and fails unknown providers closed", () => {
    assert.equal(resolveKeepaliveProvider({ sandbox: "local" }), "local");
    assert.equal(resolveKeepaliveProvider({ sandbox: "daytona" }), "daytona");
    assert.equal(resolveKeepaliveProvider({ sandbox: "e2b" }), undefined);
  });

  it("dispatches only to an enabled provider pool", () => {
    const disabled = { enabled: false, ttlMs: 0, approvalTtlMs: 0, poolMax: 20 };
    const enabled = { ...disabled, enabled: true, ttlMs: 120_000 };
    const local = { enabled: true, ttlMs: 60_000, approvalTtlMs: 300_000, poolMax: 8 };
    assert.equal(
      resolveKeepaliveDispatch(
        { sandbox: "daytona" },
        { local, daytona: disabled },
      ),
      undefined,
    );
    assert.equal(
      resolveKeepaliveDispatch(
        { sandbox: "daytona" },
        { local, daytona: enabled },
      ),
      "daytona",
    );
    assert.equal(
      resolveKeepaliveDispatch({ sandbox: "local" }, { local, daytona: enabled }),
      "local",
    );
    assert.equal(
      resolveKeepaliveDispatch({ sandbox: "e2b" }, { local, daytona: enabled }),
      undefined,
    );
  });

  it("a paused turn is NOT parked in slice 1 (destroyed as today)", async () => {
    const { engine, calls } = makeEngine({
      turnResults: [{ ok: true, stopReason: "paused" }],
    });
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    await flush();
    assert.equal(calls.acquire, 1);
    assert.equal(
      calls.acquiredEnvs[0].destroyed,
      1,
      "a paused session is torn down, not parked",
    );
    assert.equal(ctx.pool.size(), 0);
  });

  it("an aborted run signal is not parked (destroy, do not park)", async () => {
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    const controller = new AbortController();
    controller.abort();
    await runWithKeepalive(turn1(), undefined, controller.signal, ctx);
    await flush();
    assert.equal(calls.acquiredEnvs[0].destroyed, 1);
    assert.equal(ctx.pool.size(), 0);
  });

  it("a session-owned client disconnect (clientGone, signal NOT aborted) completes the turn but is NOT parked", async () => {
    // Session-owned streams survive disconnect: the run signal is never aborted, so the park
    // decision consults the separate clientGone flag the HTTP edge flips on response close.
    let gone = false;
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine, {}, () => gone);
    // The client drops mid-turn: the flag flips while the turn is in flight.
    const origRunTurn = engine.runTurn.bind(engine);
    engine.runTurn = async (env, request, emit, signal, opts) => {
      gone = true; // disconnect lands during the turn
      return origRunTurn(env, request, emit, signal, opts);
    };
    const r = await runWithKeepalive(turn1(), undefined, undefined, ctx);
    await flush();
    assert.equal(r.ok, true, "the turn still completes as today");
    assert.equal(
      calls.acquiredEnvs[0].destroyed,
      1,
      "the disconnected client's session is destroyed, not parked",
    );
    assert.equal(ctx.pool.size(), 0);
  });

  it("a durable Stop re-parks the warm session even though the browser dropped its stream", async () => {
    // The regression this file exists to prevent, replayed end to end at the dispatch seam.
    //
    // Increment 6, 2026-09-04: a warm Daytona session was Stopped from the browser and the next
    // message came back cold on a NEW sandbox. The runner log read `[control] aborted` ->
    // `harness_cancel sent=true settled=true` -> `prompt stopReason=cancelled` ->
    // `[keepalive] evict reason=no-park:cancelled`. Every ingredient of a warm park was present
    // and the sandbox was deleted anyway, because `handleStop` aborts the chat stream in the same
    // tick it sends the durable cancel, and the park predicate read the disconnect first.
    //
    // So this test asserts BOTH halves land together: the client is gone AND the run signal
    // carries the user-Stop label. Drop either one and it stops describing the product.
    let gone = false;
    const controller = new AbortController();
    const { engine, calls } = makeEngine({
      turnResults: [
        { ok: true, output: "hi", stopReason: "complete" },
        // What `run-turn.ts` returns for a Stop the harness confirmed.
        {
          ok: true,
          output: "partial",
          stopReason: "cancelled",
          cancelSettled: true,
        },
      ],
    });
    const ctx = makeCtx(engine, {}, () => gone);
    const key = "proj-1:stop-warm";

    // Turn 1: an ordinary turn, parked warm for the next message.
    await runWithKeepalive(
      turn1("stop-warm"),
      undefined,
      controller.signal,
      ctx,
    );
    await flush();
    assert.equal(ctx.pool.get(key)?.state, "idle", "turn 1 parked warm");
    const warmEnv = calls.acquiredEnvs[0];

    // Turn 2: continues on the SAME environment, and the user presses Stop mid-turn.
    const origRunTurn = engine.runTurn.bind(engine);
    engine.runTurn = async (env, request, emit, signal, opts) => {
      gone = true; // the browser aborted its own chat stream
      controller.abort(USER_STOP_ABORT_REASON); // the durable command reached this run
      return origRunTurn(env, request, emit, signal, opts);
    };
    const stopped = await runWithKeepalive(
      turn2("stop-warm"),
      undefined,
      controller.signal,
      ctx,
    );
    await flush();

    assert.equal(stopped.stopReason, "cancelled");
    assert.equal(calls.acquire, 1, "the Stop ran on the warm environment");
    assert.equal(
      warmEnv.destroyed,
      0,
      "a settled user Stop never destroys the sandbox",
    );
    assert.equal(
      ctx.pool.get(key)?.state,
      "idle",
      "re-parked warm, so the next message resumes instead of replaying cold",
    );
  });
});

describe("runWithKeepalive: races and failures", () => {
  it("a busy session REFUSES the racing turn: no eviction, no cold acquire", async () => {
    // Single-turn admission (#6417, #5539, #5538). This branch used to `evict` the busy entry
    // and cold-start ("supersede-busy"), which tore the sandbox out from under the turn that was
    // still streaming on it. Both turns then died and the session stayed locked until the lease
    // expired. The racing turn is now refused and the live turn's environment is untouched.
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    // Simulate an in-flight turn on the same session by checking the session out (busy).
    const key = "proj-1:s1";
    ctx.pool.checkoutIdle(key);
    assert.equal(ctx.pool.get(key)!.state, "busy");

    const refused = await runWithKeepalive(turn2(), undefined, undefined, ctx);

    assert.equal(refused.ok, false, "the racing turn is refused");
    assert.match(
      String(refused.error),
      /already running a turn/i,
      "the refusal says a turn is already running, so the client can keep the text",
    );
    assert.equal(
      (refused as { errorDetail?: { code?: string } }).errorDetail?.code,
      "session_turn_in_use",
      "the refusal carries the stable code, so it is never recorded as a generic `error`",
    );
    assert.equal(env1.destroyed, 0, "the live turn keeps its warm environment");
    assert.equal(calls.acquire, 1, "no rival environment is acquired");
    assert.equal(
      ctx.pool.get(key)!.state,
      "busy",
      "the live turn still owns the pool entry",
    );
  });

  it("a DESTROYED pool entry is still evicted and the new turn cold-starts", async () => {
    // The other half of the old `else if (existing)` branch. A destroyed entry (a drain, or a
    // teardown that already ran) has nothing in flight on it, so clearing the key and
    // cold-starting is correct and costs nothing warm. Only `busy` refuses.
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const key = "proj-1:s1";
    // Marked directly, because every public route that destroys a session also removes it from
    // the map. A `destroyed` entry SEATED at its key is the residue of a race: `checkoutIdle`
    // leaves its entry in the map while the turn runs, a teardown marks it destroyed underneath,
    // and `repark` then refuses to resurrect it (`session-pool.ts`, the `destroyed` guard).
    // Reproducing that race would test the pool, not this branch.
    ctx.pool.get(key)!.state = "destroyed";

    const r = await runWithKeepalive(turn2(), undefined, undefined, ctx);

    assert.equal(r.ok, true, "the new turn runs");
    assert.equal(calls.acquire, 2, "the new turn cold-starts");
  });

  it("a continuation that returns a failed result destroys the session and retries once cold", async () => {
    const { engine, calls } = makeEngine({
      // turn 0 (cold) ok; turn 1 (continuation) fails; turn 2 (cold retry) ok.
      turnResults: [
        { ok: true, stopReason: "complete" },
        { ok: false, error: "session died" },
        { ok: true, output: "recovered", stopReason: "complete" },
      ],
    });
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    const r2 = await runWithKeepalive(turn2(), undefined, undefined, ctx);
    assert.equal(env1.destroyed, 1, "the broken live session is destroyed");
    assert.equal(calls.acquire, 2, "retried once cold");
    assert.equal(r2.ok, true);
    assert.equal(r2.output, "recovered");
    assert.equal(ctx.pool.size(), 1, "the cold retry re-parked");
  });

  it("does NOT retry cold when a failed continuation already streamed to the client", async () => {
    // Streaming edge (emit defined): the continuation emits a partial answer, then fails. A cold
    // retry would push a second, successful answer after the client already saw the failed live
    // stream — a duplicate. The broken session is still evicted, but the failure is returned as-is.
    const { engine, calls } = makeEngine({
      turnResults: [
        { ok: true, stopReason: "complete" },
        { ok: false, error: "session died mid-stream" },
        { ok: true, output: "recovered", stopReason: "complete" }, // must NOT run
      ],
      turnEmits: [false, true], // the continuation streams before failing
    });
    const ctx = makeCtx(engine);
    const seen: AgentEvent[] = [];
    const emit: EmitEvent = (event) => {
      seen.push(event);
    };
    await runWithKeepalive(turn1(), emit, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    const r2 = await runWithKeepalive(turn2(), emit, undefined, ctx);

    assert.equal(
      env1.destroyed,
      1,
      "the broken live session is still destroyed",
    );
    assert.equal(
      calls.acquire,
      1,
      "no cold reacquire after the client already streamed",
    );
    assert.equal(calls.cold, 0, "no cold retry");
    assert.equal(
      r2.ok,
      false,
      "the failure is returned, not masked by a cold answer",
    );
    assert.equal(
      seen.filter((e) => e.type === "message_delta").length,
      1,
      "the client saw exactly the one live delta — no duplicated cold answer",
    );
  });

  it("eviction before a cold reacquire is AWAITED (teardown cannot overlap the new acquire)", async () => {
    // The mismatch path evicts the old env (unmounting the shared durable cwd) and then
    // cold-starts the same key. The acquire must observe the destroy as already complete.
    let destroyResolved = false;
    const { engine, calls } = makeEngine();
    const ctx = makeCtx(engine);
    await runWithKeepalive(turn1(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    // Make env1's destroy slow, and record its completion (the pool captured env1.destroy at
    // park time; the stable closure delegates to this replaceable body).
    env1.destroyImpl = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      env1.destroyed += 1;
      destroyResolved = true;
    };
    let destroyDoneAtAcquire: boolean | undefined;
    const origAcquire = engine.acquireEnvironment.bind(engine);
    engine.acquireEnvironment = async (request, signal, presigned) => {
      destroyDoneAtAcquire ??= destroyResolved;
      return origAcquire(request, signal, presigned);
    };

    await runWithKeepalive(
      turn2("s1", { model: "m2" }),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(
      destroyDoneAtAcquire,
      true,
      "the old env's destroy completed BEFORE the cold acquire started",
    );
  });
});

// --- The installed mount lease ---------------------------------------------- //
//
// A parked environment runs on the credentials its geesefs daemons were handed at mount time, not
// on the ones each dispatch signs to compute the pool key. These cases pin that the pool parks the
// installed lease and evicts to a cold rebuild before a worst-case turn could outlive it.

const KEY = "proj-1:s1";
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const TURN_BUDGET_MS = 30_000;
/** The window a lease must cover for a warm turn: the turn budget plus the fixed skew. */
const REQUIRED_WINDOW_MS = TURN_BUDGET_MS + MOUNT_LEASE_SKEW_MS;

const iso = (epochMs: number): string => new Date(epochMs).toISOString();

/** Run `fn` with a short turn budget and a frozen clock (Date only: pool timers stay real). */
async function withLeaseWindow(fn: () => Promise<void>): Promise<void> {
  const previousBudget = process.env[TOTAL_DEADLINE_ENV];
  process.env[TOTAL_DEADLINE_ENV] = String(TURN_BUDGET_MS);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  try {
    await fn();
  } finally {
    vi.useRealTimers();
    if (previousBudget === undefined) delete process.env[TOTAL_DEADLINE_ENV];
    else process.env[TOTAL_DEADLINE_ENV] = previousBudget;
  }
}

// A third plain turn: its prior conversation is turn 2's full message list.
function turn3(sessionId = "s1"): AgentRunRequest {
  return {
    harness: "claude",
    model: "m1",
    sessionId,
    ...auth,
    messages: [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
      { role: "user", content: "more" },
      { role: "assistant", content: "sure" },
      { role: "user", content: "even more" },
    ],
  };
}

describe("runWithKeepalive: the installed mount lease governs reuse", () => {
  it("a warm repark carries the INSTALLED lease, not the dispatch's fresh sign", async () => {
    await withLeaseWindow(async () => {
      const installed = T0 + 600_000; // the credentials the daemons actually hold
      const { engine, calls } = makeEngine({
        // Turn 2 signs far-future credentials that never reach a running mount.
        mountExpiresAtSequence: [
          iso(installed),
          iso(T0 + 10 * 3_600_000),
          iso(T0 + 10 * 3_600_000),
        ],
      });
      const ctx = makeCtx(engine);

      await runWithKeepalive(turn1(), undefined, undefined, ctx);
      vi.setSystemTime(T0 + 5_000);
      await runWithKeepalive(turn2(), undefined, undefined, ctx);
      assert.equal(calls.acquire, 1, "turn 2 continues warm");
      assert.equal(
        ctx.pool.get(KEY)!.credentialEpoch.mountExpiresAtMs,
        installed,
        "the repark carried the installed lease, not the fresh sign",
      );

      // Turn 3 starts close enough to the installed expiry that a worst-case turn would outlive it.
      vi.setSystemTime(installed - REQUIRED_WINDOW_MS + 1_000);
      await runWithKeepalive(turn3(), undefined, undefined, ctx);
      await flush();
      assert.equal(
        calls.acquire,
        2,
        "the expiring lease forced a cold rebuild",
      );
      assert.equal(calls.acquiredEnvs[0].destroyed, 1);
    });
  });

  it("the lease is the MINIMUM of the installed mounts (evicts on the earlier one)", async () => {
    await withLeaseWindow(async () => {
      const cwdExpiry = T0 + 600_000;
      const agentExpiry = T0 + 3_600_000;
      const { engine, calls } = makeEngine({
        mountExpiresAtSequence: [iso(cwdExpiry), iso(T0 + 10 * 3_600_000)],
        agentMountExpiresAt: iso(agentExpiry),
      });
      const ctx = makeCtx(engine);

      await runWithKeepalive(turn1(), undefined, undefined, ctx);
      assert.equal(
        ctx.pool.get(KEY)!.credentialEpoch.mountExpiresAtMs,
        cwdExpiry,
        "the parked lease is the earlier of the two mounts",
      );

      // Inside the earlier mount's window, still far from the later one's.
      vi.setSystemTime(cwdExpiry - REQUIRED_WINDOW_MS + 1_000);
      await runWithKeepalive(turn2(), undefined, undefined, ctx);
      await flush();
      assert.equal(calls.acquire, 2, "evicted on the earlier mount's expiry");
    });
  });

  const boundaryCases = [
    {
      name: "a lease exactly at the required-validity edge evicts as expiring",
      lease: (required: number) => required,
      coldAcquires: 2,
      reason: "credentials-expiring",
    },
    {
      name: "a lease one millisecond beyond the edge continues warm",
      lease: (required: number) => required + 1,
      coldAcquires: 1,
      reason: undefined,
    },
    {
      name: "a lease already in the past still evicts as expired",
      lease: () => T0 - 1,
      coldAcquires: 2,
      reason: "credentials-expired",
    },
  ];

  for (const boundary of boundaryCases) {
    it(boundary.name, async () => {
      await withLeaseWindow(async () => {
        const secondDispatchAt = T0 + 1_000;
        const required = secondDispatchAt + REQUIRED_WINDOW_MS;
        const { engine, calls } = makeEngine({
          mountExpiresAtSequence: [
            iso(boundary.lease(required)),
            iso(T0 + 10 * 3_600_000),
          ],
        });
        const ctx = makeCtx(engine);
        const cap = captureStderr();
        try {
          await runWithKeepalive(turn1(), undefined, undefined, ctx);
          vi.setSystemTime(secondDispatchAt);
          await runWithKeepalive(turn2(), undefined, undefined, ctx);
          await flush();
        } finally {
          cap.restore();
        }
        assert.equal(calls.acquire, boundary.coldAcquires);
        if (boundary.reason) {
          assert.ok(
            cap.lines.some((line) =>
              line.includes(`mismatch (${boundary.reason}) key=${KEY}`),
            ),
            `expected a ${boundary.reason} mismatch, got: ${cap.lines.join("")}`,
          );
        }
      });
    });
  }

  it("warns once per acquisition when even a fresh lease cannot cover a turn", async () => {
    await withLeaseWindow(async () => {
      const { engine } = makeEngine({
        // Shorter than the turn budget plus skew: every dispatch will rebuild cold.
        mountExpiresAtSequence: [iso(T0 + 45_000)],
      });
      const ctx = makeCtx(engine);
      const cap = captureStderr();
      let result: AgentRunResult;
      try {
        result = await runWithKeepalive(turn1(), undefined, undefined, ctx);
      } finally {
        cap.restore();
      }
      assert.equal(
        result.ok,
        true,
        "a short lease warns, it never fails the turn",
      );
      const warnings = cap.lines.filter((line) => line.includes("lease-short"));
      assert.equal(warnings.length, 1, "exactly one warning per acquisition");
      assert.ok(
        warnings[0].includes("AGENTA_MOUNTS_CREDENTIALS_TTL_SECONDS") &&
          warnings[0].includes(`${TOTAL_DEADLINE_ENV}=${TURN_BUDGET_MS}ms`),
        `the warning names both knobs: ${warnings[0]}`,
      );
    });
  });
});

describe("runWithKeepalive: the warm entry is checked against the turn log", () => {
  const KEY = "proj-1:s1";
  /** A session-owned turn 2: it writes the turn log, so it checks it. */
  const streamed = () => turn2("s1", { streamId: "stream-1" });

  /** Turn 1 runs cold and parks; the parked env last ran turn `parkedAt`. */
  async function parkedAt(parkedIndex: number, options: EngineOptions = {}) {
    const made = makeEngine(options);
    const ctx = makeCtx(made.engine);
    const reads: Array<{ sessionId: string; authorization: string }> = [];
    let answer: () => Promise<LatestTurnIndexRead> = async () => ({
      ok: true,
      turnIndex: parkedIndex,
    });
    made.engine.readLatestTurnIndex = async (sessionId, authorization) => {
      reads.push({ sessionId, authorization });
      return answer();
    };
    const r1 = await runWithKeepalive(turn1(), undefined, undefined, ctx);
    assert.equal(r1.ok, true);
    assert.equal(ctx.pool.get(KEY)?.state, "idle", "turn 1 parked warm");
    made.calls.acquiredEnvs[0].continuityTurnIndex = parkedIndex;
    return {
      ...made,
      ctx,
      reads,
      setAnswer: (next: () => Promise<LatestTurnIndexRead>) => {
        answer = next;
      },
    };
  }

  it("the latest row's turn_index equals the entry's: a warm hit", async () => {
    const { calls, ctx, reads } = await parkedAt(3);
    assert.equal(reads.length, 0, "a cold miss has nothing to check");

    const r2 = await runWithKeepalive(streamed(), undefined, undefined, ctx);

    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "no re-acquire");
    assert.equal(calls.turns[1].continuation, true);
    assert.equal(calls.turns[1].env, calls.turns[0].env);
    assert.deepEqual(reads, [{ sessionId: "s1", authorization: "ApiKey run" }]);
  });

  it("the read uses the turn's live credential when the watchdog supplies one", async () => {
    const { ctx, reads } = await parkedAt(3);

    await runWithKeepalive(streamed(), undefined, undefined, {
      ...ctx,
      credentialLease: { credential: () => "Secret leased", seed: "Secret leased" },
    });

    assert.equal(reads[0]?.authorization, "Secret leased");
  });

  it("a run with no stream id writes no turn log, so it warm-hits without a read", async () => {
    const { calls, ctx, reads, setAnswer } = await parkedAt(3);
    setAnswer(async () => ({ ok: true, turnIndex: 9 }));

    const r2 = await runWithKeepalive(turn2(), undefined, undefined, ctx);

    assert.equal(r2.ok, true);
    assert.equal(reads.length, 0, "no read");
    assert.equal(calls.acquire, 1);
    assert.equal(calls.turns[1].continuation, true);
  });

  it("another runner appended a row: evict as continuity-invalid and take the cold path", async () => {
    const { calls, ctx, setAnswer } = await parkedAt(3);
    setAnswer(async () => ({ ok: true, turnIndex: 4 }));

    const r2 = await runWithKeepalive(streamed(), undefined, undefined, ctx);

    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 2, "the cold path rebuilt the environment");
    assert.equal(calls.turns[1].continuation, false, "the cold turn replays");
    assert.notEqual(calls.turns[1].env, calls.turns[0].env);
    assert.deepEqual(
      calls.acquiredEnvs[0].destroyReasons,
      ["continuity-invalid"],
      "a stale conversation parks its sandbox, it does not delete it",
    );
  });

  it("an empty log while the entry ran a turn is a moved log, not a warm hit", async () => {
    const { calls, ctx, setAnswer } = await parkedAt(0);
    setAnswer(async () => ({ ok: true, turnIndex: undefined }));

    await runWithKeepalive(streamed(), undefined, undefined, ctx);

    assert.equal(calls.acquire, 2);
    assert.deepEqual(calls.acquiredEnvs[0].destroyReasons, [
      "continuity-invalid",
    ]);
  });

  it("the read fails: the turn fails with the named error and the entry stays parked", async () => {
    const { calls, ctx, setAnswer } = await parkedAt(3);
    setAnswer(async () => ({ ok: false, error: "HTTP 503" }));

    const r2 = await runWithKeepalive(streamed(), undefined, undefined, ctx);

    assert.equal(r2.ok, false);
    assert.equal(r2.error, WARM_SESSION_UNCONFIRMED_MESSAGE);
    assert.equal(calls.turns.length, 1, "no turn ran");
    assert.equal(calls.acquire, 1, "no cold retry");
    assert.equal(ctx.pool.get(KEY)?.state, "idle", "the entry stays");
    assert.equal(ctx.pool.get(KEY)?.environment as unknown, calls.acquiredEnvs[0]);
    assert.equal(calls.acquiredEnvs[0].destroyed, 0);
  });

  it("a read that throws is a failed read", async () => {
    const { calls, ctx, setAnswer } = await parkedAt(3);
    setAnswer(async () => {
      throw new Error("ECONNREFUSED");
    });

    const r2 = await runWithKeepalive(streamed(), undefined, undefined, ctx);

    assert.equal(r2.error, WARM_SESSION_UNCONFIRMED_MESSAGE);
    assert.equal(ctx.pool.get(KEY)?.state, "idle");
    assert.equal(calls.acquiredEnvs[0].destroyed, 0);
  });

  it("a fresh prompt whose index another runner wrote: evict as continuity-invalid, no cold retry", async () => {
    const taken: AgentRunResult = {
      ok: false,
      error: TURN_INDEX_TAKEN_MESSAGE,
      errorDetail: {
        code: "turn_index_taken",
        message: TURN_INDEX_TAKEN_MESSAGE,
        retryable: true,
        next_step: "Send the message again.",
      },
    };
    const { calls, ctx } = await parkedAt(3, {
      turnResults: [{ ok: true, output: "ok", stopReason: "complete" }, taken],
    });

    const r2 = await runWithKeepalive(streamed(), undefined, undefined, ctx);

    assert.equal(r2.ok, false);
    assert.equal(r2.error, TURN_INDEX_TAKEN_MESSAGE);
    assert.equal(calls.turns.length, 2, "no cold retry ran a third turn");
    assert.equal(calls.acquire, 1, "no cold acquire");
    assert.equal(ctx.pool.get(KEY), undefined, "the entry is evicted");
    assert.deepEqual(
      calls.acquiredEnvs[0].destroyReasons,
      ["continuity-invalid"],
      "the environment parks; nothing is deleted",
    );
  });

  it("a cold turn refused the same way parks its new environment instead of deleting it", async () => {
    const taken: AgentRunResult = {
      ok: false,
      error: TURN_INDEX_TAKEN_MESSAGE,
      errorDetail: {
        code: "turn_index_taken",
        message: TURN_INDEX_TAKEN_MESSAGE,
        retryable: true,
      },
    };
    const { engine, calls } = makeEngine({ turnResults: [taken] });
    const ctx = makeCtx(engine);

    const r1 = await runWithKeepalive(turn1(), undefined, undefined, ctx);

    assert.equal(r1.ok, false);
    assert.equal(calls.acquire, 1);
    assert.deepEqual(calls.acquiredEnvs[0].destroyReasons, [
      "continuity-invalid",
    ]);
  });
});
