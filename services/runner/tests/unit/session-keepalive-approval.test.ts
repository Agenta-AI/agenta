/**
 * Keep-alive tests across parkable ACP approval pauses.
 *
 * Two seams:
 *  - Dispatch (`runWithKeepalive`) with a fake `KeepaliveEngine` that models a paused turn setting
 *    `env.parkedApproval`, so the pool/park/resume POLICY is exercised without a live harness.
 *  - Engine (`acquireEnvironment` / `runTurn`) with a pausable fake harness, so the real park +
 *    `respondPermission` resume MECHANICS are exercised (the gate is answered on the same live
 *    session, the held prompt continues, and the post-resume update streams to the new turn).
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/session-keepalive-approval.test.ts)
 */
import { turnLogUnmoved } from "../utils/turn-log.ts";
import { driveSigns } from "../utils/drive-sign.ts";
import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// What `commitApplied` accepts: a lifecycle action's RESULT, both halves together.
type AppliedCommit = Parameters<AppliedState["commitApplied"]>[0];

import type {
  AgentEvent,
  AgentRunRequest,
  AgentRunResult,
  ChatMessage,
} from "../../src/protocol.ts";
import {
  runWithKeepalive as runWithKeepaliveNoRows,
  staleInteractionExemptTokens,
  stopParkedApprovalSession,
  type KeepaliveContext,
  type KeepaliveEngine,
} from "../../src/server.ts";
import { applyCommand } from "../../src/sessions/control-channel.ts";
import {
  RUNNER_SHUTDOWN_ABORT_REASON,
  USER_STOP_ABORT_REASON,
} from "../../src/sessions/stop-signal.ts";
import { RUNNER_RESTARTING_MESSAGE } from "../../src/engines/sandbox_agent/errors.ts";
import { resetAppliedCommandsForTest } from "../../src/sessions/applied-commands.ts";
import { SessionContinuityStore } from "../../src/engines/sandbox_agent/session-continuity.ts";
import { SessionTurnIndexTaken } from "../../src/engines/sandbox_agent/session-continuity-durable.ts";
import { WARM_SESSION_UNCONFIRMED_MESSAGE } from "../../src/lifecycle/session-coordinator.ts";
import { SessionPool } from "../../src/engines/sandbox_agent/session-pool.ts";
import {
  approvalDecisionForToolCall,
  computeCredentialEpoch,
  configFingerprint,
  mountExpiryMs,
  MOUNT_LEASE_SKEW_MS,
  type InstalledMountExpiries,
  type KeepaliveConfig,
} from "../../src/engines/sandbox_agent/session-identity.ts";
import { resolveRunLimits } from "../../src/engines/sandbox_agent/run-limits.ts";
import {
  appliedStateForRequest,
  AppliedState,
  type AppliedEnvironmentState,
} from "../../src/engines/sandbox_agent/applied-state.ts";
import type { MountCredentials } from "../../src/engines/sandbox_agent/mount.ts";
import {
  acquireEnvironment,
  runTurn,
  type ParkedApproval,
  type SandboxAgentDeps,
  type SessionEnvironment,
} from "../../src/engines/sandbox_agent.ts";
import {
  APPROVED_EXECUTION_RESULT_UNKNOWN,
  createSandboxAgentOtel,
  DEFERRED_NOT_EXECUTED_PREFIX,
  TOOL_NOT_EXECUTED_PAUSED,
} from "../../src/tracing/otel.ts";
import { captureStderr } from "../utils/capture-stderr.ts";
import { TurnApprovalRows } from "../../src/sessions/interactions.ts";
import { personAnsweredRows } from "../utils/answered-decisions.ts";

/**
 * The dispatch as production calls it: with the session's rows for this turn. Each approval
 * envelope in the request stands for an answer a person gave on the card, which the API stored
 * on the gate's row before the resume. A test that wants no stored answer passes its own
 * `approvalRows`.
 */
function runWithKeepalive(
  request: AgentRunRequest,
  emit: Parameters<typeof runWithKeepaliveNoRows>[1],
  signal: Parameters<typeof runWithKeepaliveNoRows>[2],
  ctx: KeepaliveContext,
): Promise<AgentRunResult> {
  return runWithKeepaliveNoRows(request, emit, signal, {
    ...ctx,
    approvalRows: ctx.approvalRows ?? personAnsweredRows(request),
  });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const auth = {
  telemetry: {
    exporters: { otlp: { headers: { authorization: "ApiKey run" } } },
  },
};

// ---------------------------------------------------------------------------- //
// Dispatch seam: a fake engine whose runTurn scripts each turn (pause / resume). //
// ---------------------------------------------------------------------------- //

interface TurnScript {
  /** The turn pauses on one or more parkable permission gates (records parkedApprovals). */
  approvalPause?: {
    permissionId: string;
    toolCallId: string;
    toolName?: string;
    /** Additional parkable gates in the same turn (parallel gated tool calls). */
    extraGates?: Array<{
      permissionId: string;
      toolCallId: string;
      toolName?: string;
    }>;
    /**
     * Override `approvalGateCount`. Defaults to the number of recorded gates. Set LARGER than the
     * recorded gates to model a gate that lacked a resumable id (count > map size -> unresumable,
     * no park).
     */
    gates?: number;
    /** Also flag a non-parkable (client-tool) pause this turn, so the mixed set stays cold. */
    nonParkable?: boolean;
    /** The parked gate plane; default the Claude ACP gate. */
    gateType?: ParkedApproval["gateType"];
  };
  /** The turn pauses on a non-Claude gate (Pi relay / client tool): paused, no parkedApproval. */
  nonClaudePause?: boolean;
  /** Override the completed result. */
  result?: AgentRunResult;
  /** Tool-call ids the turn "emitted" (folded into the park fingerprint). */
  toolCallIds?: string[];
  /** Hold the turn pending until released (models an in-flight resume for the double-answer case). */
  hold?: boolean;
  /** The turn throws before it emits anything (models a live resume that fails early). */
  throws?: boolean;
}

interface DispatchFakeEnv {
  id: number;
  /** The environment owns what it applied (lifecycle migration, step 2). The pool reads it. */
  readonly appliedState: AppliedEnvironmentState;
  commitApplied: (result: AppliedCommit) => void;
  destroyed: number;
  turnsCleared: number;
  lastTurnToolCallIds: string[];
  parkedApprovals: Map<string, ParkedApproval>;
  /** Stamped at acquire from the credentials this env "mounted", as the real helpers do. */
  installedMountExpiries: InstalledMountExpiries;
  parkedApproval?: ParkedApproval;
  parkedTurnId?: string;
  approvalGateCount: number;
  nonParkablePauseCount: number;
  clearTurn: () => void;
  destroyImpl: () => Promise<void>;
  destroy: () => Promise<void>;
}

function makeApprovalEngine(
  scripts: TurnScript[] = [],
  mountOpts: { expiresAt?: string } = {},
) {
  const calls = {
    resolveMount: 0,
    acquire: 0,
    cold: 0,
    turns: [] as Array<{ env: DispatchFakeEnv; opts: any; idx: number }>,
    resumes: [] as Array<{
      permissionId: string;
      reply: string;
      toolCallId: string;
    }>,
    settledBeforePrompts: [] as Array<{
      permissionId: string;
      reply: string;
      toolCallId: string;
    }>,
    prompts: [] as string[],
    acquiredEnvs: [] as DispatchFakeEnv[],
    /** One control per approvalPause turn: settle the parked prompt promise from the test. */
    promptControls: [] as Array<{
      resolve: (value: unknown) => void;
      reject: (err: unknown) => void;
    }>,
  };
  const holds = new Map<number, () => void>();

  let nextEnvId = 1;
  // Seeded from the acquiring request, exactly as `prepareEnvironmentSetup` does. The approval
  // tests care about this most: a resume must NOT be able to move it.
  const makeEnv = (request: AgentRunRequest): DispatchFakeEnv => {
    const applied = appliedStateForRequest(request);
    const env: DispatchFakeEnv = {
      id: nextEnvId++,
      get appliedState() {
        return applied.appliedState;
      },
      commitApplied: (result) => applied.commitApplied(result),
      destroyed: 0,
      turnsCleared: 0,
      lastTurnToolCallIds: [],
      parkedApprovals: new Map(),
      installedMountExpiries: {},
      parkedApproval: undefined,
      approvalGateCount: 0,
      nonParkablePauseCount: 0,
      clearTurn: () => {
        env.turnsCleared += 1;
      },
      destroyImpl: async () => {
        env.destroyed += 1;
      },
      destroy: () => env.destroyImpl(),
    };
    return env;
  };

  const signedMount = (): MountCredentials => ({
    region: "us-east-1",
    bucket: "b",
    prefix: "mounts/proj/mount",
    accessKey: "AK",
    secretKey: "SK",
    expiresAt: mountOpts.expiresAt,
    projectId: "proj-1",
  });

  const applyScript = async (
    env: DispatchFakeEnv,
    request: AgentRunRequest,
    opts: any,
  ): Promise<AgentRunResult> => {
    const idx = calls.turns.length;
    const script = scripts[idx] ?? {};
    // Mirror the real runTurn per-turn reset and carried-gate reseed.
    env.parkedApprovals = new Map();
    env.parkedApproval = undefined;
    env.approvalGateCount = 0;
    env.nonParkablePauseCount = 0;
    for (const gate of opts?.resume?.carriedForward ?? []) {
      env.parkedApprovals.set(gate.toolCallId, gate);
      env.parkedApproval ??= gate;
    }
    env.approvalGateCount = env.parkedApprovals.size;
    env.lastTurnToolCallIds = script.toolCallIds ?? [];
    calls.turns.push({ env, opts, idx });
    if (opts?.resume) {
      // The warm resume carries a LIST of decisions (one per parked gate).
      for (const decision of opts.resume.decisions) {
        calls.resumes.push({
          permissionId: decision.permissionId,
          reply: decision.reply,
          toolCallId: decision.toolCallId,
        });
      }
    }
    if (opts?.settleApprovalsThenPrompt) {
      for (const decision of opts.settleApprovalsThenPrompt.decisions) {
        calls.settledBeforePrompts.push({
          permissionId: decision.permissionId,
          reply: decision.reply,
          toolCallId: decision.toolCallId,
        });
      }
      const tail = request.messages?.[request.messages.length - 1];
      if (tail?.role === "user" && typeof tail.content === "string") {
        calls.prompts.push(tail.content);
      }
    }
    if (script.hold) {
      await new Promise<void>((resolve) => holds.set(idx, resolve));
    }
    if (script.throws) throw new Error("scripted turn failure");
    if (script.approvalPause) {
      const gateType = script.approvalPause.gateType ?? "claude-acp-permission";
      const parkableGates = [
        {
          permissionId: script.approvalPause.permissionId,
          toolCallId: script.approvalPause.toolCallId,
          toolName: script.approvalPause.toolName,
        },
        ...(script.approvalPause.extraGates ?? []),
      ];
      // approvalGateCount defaults to the recorded-gate count; a larger override models a gate
      // that lacked a resumable id (count > map size -> the dispatch treats the set as unresumable).
      env.approvalGateCount =
        script.approvalPause.gates ?? parkableGates.length;
      env.nonParkablePauseCount = script.approvalPause.nonParkable ? 1 : 0;
      // The held original prompt: pending until the test settles it (mirrors the real Claude
      // prompt that never resolves on an unanswered gate). One prompt per turn, shared by every
      // parked gate. Carries the same swallowing catch runTurn attaches, so a test-driven
      // rejection is never unhandled.
      const promptPromise = new Promise((resolve, reject) => {
        calls.promptControls.push({ resolve, reject });
      });
      promptPromise.catch(() => {});
      for (const gate of parkableGates) {
        const record: ParkedApproval = {
          gateType,
          permissionId: gate.permissionId,
          toolCallId: gate.toolCallId,
          toolName: gate.toolName,
          args: {},
          interactionToken: gate.toolCallId,
          promptPromise,
        };
        env.parkedApprovals.set(gate.toolCallId, record);
        env.parkedApproval ??= record;
      }
      return { ok: true, stopReason: "paused" };
    }
    if (script.nonClaudePause) return { ok: true, stopReason: "paused" };
    if (opts?.resume?.carriedForward?.length) {
      return { ok: true, stopReason: "paused" };
    }
    return script.result ?? { ok: true, output: "ok", stopReason: "complete" };
  };

  const engine: KeepaliveEngine = {
    async resolveKeepaliveMount(_request) {
      calls.resolveMount += 1;
      return signedMount();
    },
    async acquireEnvironment(request, _signal, _presigned) {
      calls.acquire += 1;
      const env = makeEnv(request);
      const expiry = mountExpiryMs(mountOpts.expiresAt);
      if (expiry !== undefined) env.installedMountExpiries.cwd = expiry;
      calls.acquiredEnvs.push(env);
      return { ok: true, env: env as unknown as SessionEnvironment };
    },
    async runTurn(env, request, _emit, _signal, opts) {
      return applyScript(env as unknown as DispatchFakeEnv, request, opts);
    },
    readLatestTurnIndex: turnLogUnmoved,
    signDrive: driveSigns,
    async runCold(_request, _emit, _signal, _presigned) {
      calls.cold += 1;
      return { ok: true, output: "cold", stopReason: "complete" };
    },
  };

  return {
    engine,
    calls,
    releaseHold: (idx: number) => holds.get(idx)?.(),
  };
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

const POOL_KEY = "proj-1:s1";

/** A turn that pauses on a Claude ACP permission gate for tool-call `tc-gate`. */
function pauseTurn(sessionId = "s1"): AgentRunRequest {
  return {
    harness: "claude",
    model: "m1",
    sessionId,
    ...auth,
    messages: [{ role: "user", content: "do X" }],
  };
}

/** The FE's approval resume: the gated assistant tool_call plus the {approved} envelope. */
function approveResume(
  approved = true,
  overrides: Partial<AgentRunRequest> = {},
  toolName = "commit",
): AgentRunRequest {
  return {
    harness: "claude",
    model: "m1",
    sessionId: "s1",
    ...auth,
    messages: [
      { role: "user", content: "do X" },
      {
        role: "assistant",
        content: [
          { type: "tool_call", toolCallId: "tc-gate", toolName },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            toolCallId: "tc-gate",
            output: { approved, interactionToken: "tc-gate" },
          },
        ],
      },
    ],
    ...overrides,
  };
}

/** A resume carrying every parked call plus the answer envelopes supplied in this request. */
function approveResumeMulti(
  answers: Array<{ toolCallId: string; toolName?: string; approved: boolean }>,
  parkedCalls: Array<{ toolCallId: string; toolName?: string }> = answers.map(
    ({ toolCallId, toolName }) => ({ toolCallId, toolName }),
  ),
  priorAnswers: Array<{ toolCallId: string; approved: boolean }> = [],
): AgentRunRequest {
  return {
    harness: "claude",
    model: "m1",
    sessionId: "s1",
    ...auth,
    messages: [
      { role: "user", content: "do X" },
      {
        role: "assistant",
        content: parkedCalls.map((gate) => ({
          type: "tool_call",
          toolCallId: gate.toolCallId,
          toolName: gate.toolName ?? "commit",
        })),
      },
      ...priorAnswers.map((answer) => ({
        role: "user" as const,
        content: [
          {
            type: "tool_result" as const,
            toolCallId: answer.toolCallId,
            output: {
              approved: answer.approved,
              interactionToken: answer.toolCallId,
            },
          },
        ],
      })),
      {
        role: "user",
        content: answers.map((answer) => ({
          type: "tool_result",
          toolCallId: answer.toolCallId,
          output: {
            approved: answer.approved,
            interactionToken: answer.toolCallId,
          },
        })),
      },
    ],
  };
}
describe("runWithKeepalive: approval park + resume", () => {
  it("parks a paused Claude gate in awaiting_approval, then answers it live on the resume (approve)", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);

    const r1 = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    assert.equal(r1.stopReason, "paused");
    assert.equal(ctx.pool.size(), 1, "the paused Claude gate parked");
    assert.equal(ctx.pool.get(POOL_KEY)!.state, "awaiting_approval");
    assert.equal(
      calls.acquiredEnvs[0].destroyed,
      0,
      "the parked session is kept alive, not destroyed",
    );

    const r2 = await runWithKeepalive(
      approveResume(true),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "the resume did NOT re-acquire");
    assert.equal(calls.resumes.length, 1, "the gate is answered exactly once");
    assert.equal(calls.resumes[0].permissionId, "perm-1");
    assert.equal(
      calls.resumes[0].reply,
      "once",
      "approve -> respondPermission once",
    );
    assert.equal(calls.resumes[0].toolCallId, "tc-gate");
    assert.equal(
      calls.turns[1].env,
      calls.turns[0].env,
      "the resume ran on the SAME live environment",
    );
    assert.equal(
      ctx.pool.get(POOL_KEY)!.state,
      "idle",
      "a completing resume re-parks idle",
    );
  });

  it("parks and resumes a Pi DIALOG gate exactly like the Claude gate (server guard accepts it)", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
          gateType: "pi-acp-permission",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);

    const r1 = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    assert.equal(r1.stopReason, "paused");
    assert.equal(
      ctx.pool.get(POOL_KEY)!.state,
      "awaiting_approval",
      "the Pi dialog gate parked (not rejected as an unrecognized gate type)",
    );

    const r2 = await runWithKeepalive(
      approveResume(true),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "the resume did NOT re-acquire cold");
    assert.equal(calls.resumes.length, 1, "the Pi gate is answered live once");
    assert.equal(calls.resumes[0].reply, "once");
  });

  it("parks and resumes a Codex ACP gate exactly like the Claude gate", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-codex",
          toolCallId: "tc-gate",
          toolName: "pnpm test",
          gateType: "codex-acp-permission",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);

    const r1 = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    assert.equal(r1.stopReason, "paused");
    assert.equal(ctx.pool.get(POOL_KEY)!.state, "awaiting_approval");

    const r2 = await runWithKeepalive(
      approveResume(true, {}, "pnpm test"),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "the resume did NOT re-acquire cold");
    assert.deepEqual(calls.resumes, [
      {
        permissionId: "perm-codex",
        reply: "once",
        toolCallId: "tc-gate",
      },
    ]);
  });

  it("answers a denied gate live with reject on the resume", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const r2 = await runWithKeepalive(
      approveResume(false),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.resumes.length, 1);
    assert.equal(
      calls.resumes[0].reply,
      "reject",
      "deny -> respondPermission reject",
    );
  });

  it("settles a rewritten denial then prompts a trailing fresh user turn on the warm session", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);

    const request: AgentRunRequest = {
      ...pauseTurn(),
      messages: [
        { role: "user", content: "do X" },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
            {
              type: "tool_result",
              toolCallId: "tc-gate",
              output: { approved: false, interactionToken: "tc-gate" },
            },
          ],
        },
        { role: "user", content: "What was the codeword I gave you?" },
      ],
    };

    const result = await runWithKeepalive(
      request,
      undefined,
      undefined,
      ctx,
    );

    assert.equal(result.ok, true);
    assert.equal(calls.acquire, 1, "the fresh turn kept the warm environment");
    assert.equal(calls.resumes.length, 0, "it did not take approval-resume");
    assert.deepEqual(calls.settledBeforePrompts, [
      { permissionId: "perm-1", reply: "reject", toolCallId: "tc-gate" },
    ]);
    assert.deepEqual(calls.prompts, ["What was the codeword I gave you?"]);
    assert.equal(calls.turns[1].opts.continuation, true);
    assert.equal(calls.turns[1].env, calls.turns[0].env);
  });

  it("stays warm across a resume whose start write was a benign 409 (compared by turn_index)", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    // The turn log as the api keeps it: one row per index, the first writer's turn id wins.
    const ledger = new Map<number, string | undefined>();
    const turnIndexes = [0, 0, 1]; // pause, its resume (same index), the next fresh prompt
    const runScripted = engine.runTurn;
    engine.runTurn = async (env, request, emit, signal, opts) => {
      const index = turnIndexes[calls.turns.length];
      (env as unknown as { continuityTurnIndex?: number }).continuityTurnIndex =
        index;
      if (!ledger.has(index)) ledger.set(index, request.turnId);
      return runScripted(env, request, emit, signal, opts);
    };
    const reads: string[] = [];
    engine.readLatestTurnIndex = async (sessionId) => {
      reads.push(sessionId);
      return { ok: true, turnIndex: Math.max(...ledger.keys()) };
    };
    const ctx = makeCtx(engine);

    await runWithKeepalive(
      { ...pauseTurn(), turnId: "t-pause" },
      undefined,
      undefined,
      ctx,
    );
    const resumed = await runWithKeepalive(
      approveResume(true, { turnId: "t-resume", streamId: "stream-1" }),
      undefined,
      undefined,
      ctx,
    );
    const next = await runWithKeepalive(
      {
        harness: "claude",
        model: "m1",
        sessionId: "s1",
        turnId: "t-next",
        streamId: "stream-1",
        ...auth,
        messages: [{ role: "user", content: "and then?" }],
      },
      undefined,
      undefined,
      ctx,
    );

    assert.equal(resumed.ok, true);
    assert.equal(next.ok, true);
    assert.equal(
      ledger.get(0),
      "t-pause",
      "the resume's write was refused, so the row keeps the paused turn's id",
    );
    assert.deepEqual(reads, ["s1", "s1"], "the resume and the next turn both checked");
    assert.equal(calls.acquire, 1, "every turn stayed on the warm environment");
    assert.equal(calls.turns[2].env, calls.turns[0].env);
    assert.equal(calls.turns[2].opts.continuation, true);
  });

  it("a parked approval whose turn log moved on is evicted as continuity-invalid", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    engine.readLatestTurnIndex = async () => ({ ok: true, turnIndex: 5 });
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const parked = calls.acquiredEnvs[0];
    const reasons: Array<string | undefined> = [];
    parked.destroy = ((opts?: { reason?: string }) => {
      reasons.push(opts?.reason);
      return parked.destroyImpl();
    }) as DispatchFakeEnv["destroy"];

    await runWithKeepalive(
      approveResume(true, { streamId: "stream-1" }),
      undefined,
      undefined,
      ctx,
    );

    assert.equal(calls.resumes.length, 0, "the stale park was not resumed");
    assert.equal(calls.acquire, 2, "the reply took the cold path");
    assert.deepEqual(reasons, ["continuity-invalid"]);
  });

  it("a parked approval whose project drive no longer signs is evicted and its sandbox deleted", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const parked = calls.acquiredEnvs[0];
    (parked as unknown as { drives: unknown[] }).drives = [
      { slug: "prices", access: "read-write", isHome: false, credentials: { accessKey: "AK" } },
    ];
    const signed: string[] = [];
    engine.signDrive = async (drive) => {
      signed.push(drive.slug!);
      return null;
    };
    const reasons: Array<string | undefined> = [];
    parked.destroy = ((opts?: { reason?: string }) => {
      reasons.push(opts?.reason);
      return parked.destroyImpl();
    }) as DispatchFakeEnv["destroy"];

    await runWithKeepalive(approveResume(true), undefined, undefined, ctx);

    assert.deepEqual(signed, ["prices"]);
    assert.equal(calls.resumes.length, 0, "the park was not resumed");
    assert.equal(calls.acquire, 2, "the reply took the cold path");
    assert.deepEqual(reasons, ["drive-revoked"]);
  });

  it("an approval evicted for another reason still deletes its sandbox when a drive no longer signs", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const parked = calls.acquiredEnvs[0];
    (parked as unknown as { drives: unknown[] }).drives = [
      { slug: "prices", access: "read-write", isHome: false, credentials: { accessKey: "AK" } },
    ];
    engine.signDrive = async () => null;
    const reasons: Array<string | undefined> = [];
    parked.destroy = ((opts?: { reason?: string }) => {
      reasons.push(opts?.reason);
      return parked.destroyImpl();
    }) as DispatchFakeEnv["destroy"];

    // An edited history: alone, that evicts as continuity-invalid and parks the sandbox.
    const edited = approveResume(true, {
      messages: [
        { role: "user", content: "do X EDITED" },
        {
          role: "assistant",
          content: [{ type: "tool_call", toolCallId: "tc-gate", toolName: "commit" }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", toolCallId: "tc-gate", output: { approved: true } }],
        },
      ],
    });
    await runWithKeepalive(edited, undefined, undefined, ctx);

    assert.equal(calls.resumes.length, 0);
    assert.deepEqual(reasons, ["drive-revoked"]);
  });

  it("a failed turn-log read refuses the resume and keeps the approval parked", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    engine.readLatestTurnIndex = async () => ({ ok: false, error: "HTTP 502" });

    const result = await runWithKeepalive(
      approveResume(true, { streamId: "stream-1" }),
      undefined,
      undefined,
      ctx,
    );

    assert.equal(result.ok, false);
    assert.equal(result.error, WARM_SESSION_UNCONFIRMED_MESSAGE);
    assert.equal(calls.resumes.length, 0);
    assert.equal(calls.acquire, 1);
    assert.equal(ctx.pool.get(POOL_KEY)?.state, "awaiting_approval");
    assert.equal(calls.acquiredEnvs[0].destroyed, 0);
  });

  it("ignores a denied tool result older than the last assistant message", () => {
    const request: AgentRunRequest = {
      messages: [
        { role: "user", content: "first" },
        {
          role: "assistant",
          content: [
            {
              type: "tool_result",
              toolCallId: "tc-gate",
              toolName: "commit",
              output: { approved: false, interactionToken: "tc-gate" },
            },
          ],
        },
        { role: "user", content: "second" },
        { role: "assistant", content: "finished a later turn" },
        { role: "user", content: "fresh question" },
      ],
    };

    assert.equal(
      approvalDecisionForToolCall(
        request,
        {
          toolCallId: "tc-gate",
          interactionToken: "tc-gate",
          toolName: "commit",
          args: {},
        },
        personAnsweredRows(request),
      ),
      undefined,
    );
  });

  it("logs park-approval and resume-approve/reject", async () => {
    const cap = captureStderr();
    try {
      const { engine } = makeApprovalEngine([
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
          },
          toolCallIds: ["tc-gate"],
        },
      ]);
      const ctx = makeCtx(engine);
      await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
      await runWithKeepalive(approveResume(true), undefined, undefined, ctx);
      assert.ok(cap.lines.some((l) => l.includes("park-approval")));
      assert.ok(
        cap.lines.some((l) => l.includes("resume ") && l.includes("approve=1")),
      );
    } finally {
      cap.restore();
    }
  });

  it("parks a two-gate turn and answers BOTH gates live on one resume", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-1",
          toolName: "read_a",
          extraGates: [
            { permissionId: "perm-2", toolCallId: "tc-2", toolName: "read_b" },
          ],
        },
        toolCallIds: ["tc-1", "tc-2"],
      },
    ]);
    const ctx = makeCtx(engine);

    const r1 = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    assert.equal(r1.stopReason, "paused");
    assert.equal(
      ctx.pool.get(POOL_KEY)!.state,
      "awaiting_approval",
      "a two-gate turn parks (no longer forced cold)",
    );

    const r2 = await runWithKeepalive(
      approveResumeMulti([
        { toolCallId: "tc-1", toolName: "read_a", approved: true },
        { toolCallId: "tc-2", toolName: "read_b", approved: true },
      ]),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "the resume did NOT re-acquire cold");
    assert.equal(
      calls.resumes.length,
      2,
      "respondPermission is called once per parked gate",
    );
    assert.deepEqual(
      calls.resumes.map((r) => `${r.toolCallId}:${r.reply}`).sort(),
      ["tc-1:once", "tc-2:once"],
    );
  });

  it("resumes a two-gate turn with deny-one-approve-one, each gate answered on its own id", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-1",
          toolName: "read_a",
          extraGates: [
            { permissionId: "perm-2", toolCallId: "tc-2", toolName: "read_b" },
          ],
        },
        toolCallIds: ["tc-1", "tc-2"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);

    const r2 = await runWithKeepalive(
      approveResumeMulti([
        { toolCallId: "tc-1", toolName: "read_a", approved: false },
        { toolCallId: "tc-2", toolName: "read_b", approved: true },
      ]),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.resumes.length, 2);
    assert.deepEqual(
      calls.resumes.map((r) => `${r.toolCallId}:${r.reply}`).sort(),
      ["tc-1:reject", "tc-2:once"],
      "the denied gate rejects and the approved gate runs, each by its own id",
    );
  });

  it("spares every parked token while a partial answer re-parks and then completes live", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-1",
          toolName: "read_a",
          extraGates: [
            { permissionId: "perm-2", toolCallId: "tc-2", toolName: "read_b" },
          ],
        },
        toolCallIds: ["tc-1", "tc-2"],
      },
    ]);
    const ctx = makeCtx(engine);
    const parkedCalls = [
      { toolCallId: "tc-1", toolName: "read_a" },
      { toolCallId: "tc-2", toolName: "read_b" },
    ];
    await runWithKeepalive(
      { ...pauseTurn(), turnId: "t-pause" },
      undefined,
      undefined,
      ctx,
    );
    // A Stop compares its target turn with this id, so each park records the parking turn.
    assert.equal(calls.acquiredEnvs[0].parkedTurnId, "t-pause");

    const partialRequest = {
      ...approveResumeMulti(
        [{ toolCallId: "tc-1", toolName: "read_a", approved: true }],
        parkedCalls,
      ),
      turnId: "t-partial",
    };
    assert.deepEqual(
      staleInteractionExemptTokens(
        partialRequest,
        calls.acquiredEnvs[0].parkedApprovals,
        personAnsweredRows(partialRequest),
      ),
      ["tc-1", "tc-2"],
      "the carried gate must survive the turn-start stale sweep",
    );

    const r2 = await runWithKeepalive(
      partialRequest,
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r2.stopReason, "paused");
    assert.equal(
      calls.acquire,
      1,
      "the partial answer stayed on the live environment",
    );
    assert.deepEqual(calls.resumes, [
      { permissionId: "perm-1", reply: "once", toolCallId: "tc-1" },
    ]);
    assert.equal(ctx.pool.get(POOL_KEY)?.state, "awaiting_approval");
    assert.equal(
      calls.acquiredEnvs[0].parkedTurnId,
      "t-partial",
      "the re-park on resume records the resume's turn, the turn that holds the gate",
    );
    assert.deepEqual(
      [...calls.acquiredEnvs[0].parkedApprovals.keys()],
      ["tc-2"],
      "the untouched gate re-parked with a fresh approval lease",
    );
    assert.deepEqual(
      calls.turns[1].opts.resume.carriedForward.map(
        (gate: ParkedApproval) => gate.permissionId,
      ),
      ["perm-2"],
    );

    const r3 = await runWithKeepalive(
      approveResumeMulti(
        [{ toolCallId: "tc-2", toolName: "read_b", approved: false }],
        parkedCalls,
        [{ toolCallId: "tc-1", approved: true }],
      ),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(r3.stopReason, "complete");
    assert.equal(
      calls.acquire,
      1,
      "both partial requests matched the live history fingerprint",
    );
    assert.deepEqual(calls.resumes, [
      { permissionId: "perm-1", reply: "once", toolCallId: "tc-1" },
      { permissionId: "perm-2", reply: "reject", toolCallId: "tc-2" },
    ]);
    assert.equal(ctx.pool.get(POOL_KEY)?.state, "idle");
  });

  it("evicts a two-gate park when the request answers zero gates", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-1",
          extraGates: [{ permissionId: "perm-2", toolCallId: "tc-2" }],
        },
        toolCallIds: ["tc-1", "tc-2"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);

    const zeroAnswerRequest = approveResumeMulti(
      [],
      [{ toolCallId: "tc-1" }, { toolCallId: "tc-2" }],
    );
    assert.equal(
      staleInteractionExemptTokens(
        zeroAnswerRequest,
        calls.acquiredEnvs[0].parkedApprovals,
        personAnsweredRows(zeroAnswerRequest),
      ),
      undefined,
      "zero answers leave stale cancellation enabled",
    );

    await runWithKeepalive(zeroAnswerRequest, undefined, undefined, ctx);

    assert.equal(calls.resumes.length, 0);
    assert.equal(
      calls.acquire,
      2,
      "zero answers kept the existing cold fallback",
    );
  });
});

describe("runWithKeepalive: never-park gate types stay cold", () => {
  it("a non-parkable gate pause (Pi file relay / client-tool MCP) never parks, tears down cold", async () => {
    const cap = captureStderr();
    try {
      const { engine, calls } = makeApprovalEngine([{ nonClaudePause: true }]);
      const ctx = makeCtx(engine);
      const r = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
      assert.equal(r.stopReason, "paused");
      assert.equal(
        calls.acquiredEnvs[0].destroyed,
        1,
        "no parked approval -> torn down as today",
      );
      assert.equal(ctx.pool.size(), 0, "nothing parked");
      assert.ok(cap.lines.some((l) => l.includes("non-parkable-gate-no-park")));
    } finally {
      cap.restore();
    }
  });

  it("a turn with an unresumable gate (pending count exceeds recorded gates) stays cold", async () => {
    const cap = captureStderr();
    try {
      // Two gates pended but only one carried a resumable id (map size 1, count 2): the set is not
      // fully resumable, so the whole turn falls to the cold path.
      const { engine, calls } = makeApprovalEngine([
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
            gates: 2,
          },
          toolCallIds: ["tc-gate"],
        },
      ]);
      const ctx = makeCtx(engine);
      const r = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
      assert.equal(r.stopReason, "paused");
      assert.equal(
        calls.acquiredEnvs[0].destroyed,
        1,
        "a gate that cannot be resumed live -> cold",
      );
      assert.equal(ctx.pool.size(), 0);
      assert.ok(cap.lines.some((l) => l.includes("unresumable-gate-no-park")));
    } finally {
      cap.restore();
    }
  });

  it("a mixed set (an approval gate plus a client-tool pause) stays cold", async () => {
    const cap = captureStderr();
    try {
      // One parkable approval gate AND one non-parkable client-tool pause in the same turn: only
      // the cold path can multiplex the mixed set, so the whole turn stays cold.
      const { engine, calls } = makeApprovalEngine([
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
            nonParkable: true,
          },
          toolCallIds: ["tc-gate"],
        },
      ]);
      const ctx = makeCtx(engine);
      const r = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
      assert.equal(r.stopReason, "paused");
      assert.equal(calls.acquiredEnvs[0].destroyed, 1, "mixed set -> cold");
      assert.equal(ctx.pool.size(), 0);
      assert.ok(cap.lines.some((l) => l.includes("mixed-gate-no-park")));
    } finally {
      cap.restore();
    }
  });
});

describe("runWithKeepalive: approval resume validation degrades to cold", () => {
  async function parkThenResume(
    resume: AgentRunRequest,
    mountOpts: { expiresAt?: string } = {},
  ) {
    const { engine, calls } = makeApprovalEngine(
      [
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
          },
          toolCallIds: ["tc-gate"],
        },
        { result: { ok: true, output: "cold", stopReason: "complete" } },
      ],
      mountOpts,
    );
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    await runWithKeepalive(resume, undefined, undefined, ctx);
    return { calls, env1, ctx };
  }

  it("an edited history evicts the parked approval and cold-starts", async () => {
    const edited = approveResume(true, {
      messages: [
        { role: "user", content: "do X EDITED" },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              toolCallId: "tc-gate",
              output: { approved: true },
            },
          ],
        },
      ],
    });
    const { calls, env1 } = await parkThenResume(edited);
    assert.equal(env1.destroyed, 1, "the parked approval session is destroyed");
    assert.equal(calls.acquire, 2, "cold-started a fresh env");
    assert.equal(
      calls.resumes.length,
      0,
      "no live respondPermission on a mismatch",
    );
  });

  it("an expired parked mount evicts the approval and cold-starts (hard mount-expiry bound)", async () => {
    // The parked session's mount credentials are already past expiry: its durable cwd can no longer
    // be written, so even a matching decision + history must degrade to cold.
    const { calls, env1 } = await parkThenResume(approveResume(true), {
      expiresAt: "2000-01-01T00:00:00.000Z",
    });
    assert.equal(env1.destroyed, 1, "the expired parked session is destroyed");
    assert.equal(calls.acquire, 2, "cold-started a fresh env");
    assert.equal(
      calls.resumes.length,
      0,
      "no live respondPermission on an expired mount",
    );
  });

  it("an approval for a different toolCallId (no match) evicts to cold", async () => {
    const wrongId = approveResume(true, {
      messages: [
        { role: "user", content: "do X" },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              toolCallId: "tc-OTHER",
              output: { approved: true },
            },
          ],
        },
      ],
    });
    const { calls, env1 } = await parkThenResume(wrongId);
    assert.equal(env1.destroyed, 1);
    assert.equal(calls.acquire, 2);
    assert.equal(calls.resumes.length, 0);
  });

  it("an out-of-band answer carrying NO history resumes live instead of evicting", async () => {
    // What an inbox / webhook / CLI sends: the parked call and its {approved} envelope, built
    // from the durable interaction row, with no conversation attached. Its prior-history
    // fingerprint can never equal the parked session's, so comparing it would evict the only
    // session that could resume — issue #5593's "approval-mismatch (history)".
    const outOfBand: AgentRunRequest = {
      harness: "claude",
      model: "m1",
      sessionId: "s1",
      ...auth,
      messages: [
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
            {
              type: "tool_result",
              toolCallId: "tc-gate",
              toolName: "commit",
              output: { approved: true, interactionToken: "tc-gate" },
            },
          ],
        },
      ],
    };
    const { calls, env1 } = await parkThenResume(outOfBand);
    assert.equal(env1.destroyed, 0, "the parked session was NOT evicted");
    assert.equal(calls.acquire, 1, "no cold re-acquire");
    assert.equal(calls.resumes.length, 1, "the gate was answered live");
    assert.equal(calls.resumes[0].reply, "once");
    assert.equal(calls.resumes[0].permissionId, "perm-1");
  });

  it("an out-of-band DENY carrying no history also resumes live", async () => {
    const outOfBand: AgentRunRequest = {
      harness: "claude",
      model: "m1",
      sessionId: "s1",
      ...auth,
      messages: [
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
            {
              type: "tool_result",
              toolCallId: "tc-gate",
              toolName: "commit",
              output: { approved: false, interactionToken: "tc-gate" },
            },
          ],
        },
      ],
    };
    const { calls, env1 } = await parkThenResume(outOfBand);
    assert.equal(env1.destroyed, 0);
    assert.equal(calls.acquire, 1);
    assert.equal(calls.resumes.length, 1);
    assert.equal(calls.resumes[0].reply, "reject");
  });
});

describe("runWithKeepalive: the warm resume takes its decision only from the row", () => {
  /** Park on `tc-gate`, then send `resume` with the given session rows for that turn. */
  async function parkThenResumeWith(
    resume: AgentRunRequest,
    approvalRows: TurnApprovalRows,
  ) {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
      { result: { ok: true, output: "cold", stopReason: "complete" } },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    const result = await runWithKeepalive(resume, undefined, undefined, {
      ...ctx,
      approvalRows,
    });
    return { calls, env1, result };
  }

  const row = (status: string, approved = true) => ({
    token: "tc-gate",
    kind: "user_approval",
    status,
    data: {
      request: { tool: "commit", args: {} },
      resolution: { approved },
    },
  });

  it("an envelope for a pending row does not resume the parked gate, and claims nothing", async () => {
    const claims: string[] = [];
    const rows = new TurnApprovalRows([row("pending")], async (token) => {
      claims.push(token);
      return true;
    });
    const { calls, env1 } = await parkThenResumeWith(approveResume(true), rows);
    assert.equal(calls.resumes.length, 0, "the parked gate is not answered");
    assert.equal(env1.destroyed, 1, "the dispatch degrades to cold");
    assert.equal(calls.turns[1].opts.resume, undefined);
    assert.deepEqual(claims, [], "the pending row is not touched");
  });

  it("a flipped verdict does not resume live; the row's denial is what the cold gate gets", async () => {
    const rows = new TurnApprovalRows([row("responded", false)], async () => true);
    const { calls } = await parkThenResumeWith(approveResume(true), rows);
    assert.equal(calls.resumes.length, 0, "the envelope's approve is not used");
    assert.deepEqual(
      await calls.turns[1].opts.approvalRows.claimAll(),
      [
        {
          key: "commit#{}",
          decision: { decision: "deny", interactionToken: "tc-gate" },
          token: "tc-gate",
        },
      ],
      "the cold turn carries the person's denial from the row",
    );
  });

  it("a person's approval claims the row, then resumes the parked gate once", async () => {
    const journal: string[] = [];
    const rows = new TurnApprovalRows([row("responded")], async (token) => {
      journal.push(`claim ${token}`);
      return true;
    });
    const { calls, env1, result } = await parkThenResumeWith(
      approveResume(true),
      rows,
    );
    assert.equal(result.ok, true);
    assert.equal(env1.destroyed, 0, "the parked session resumed live");
    assert.deepEqual(calls.resumes, [
      { permissionId: "perm-1", reply: "once", toolCallId: "tc-gate" },
    ]);
    assert.deepEqual(journal, ["claim tc-gate"], "claimed once, before the resume");
    assert.equal(
      calls.turns[1].opts.approvalRows,
      rows,
      "the resume turn gets the same rows, so the claim is not repeated",
    );
  });

  it("a lost claim leaves the gate unanswered: no live resume, no second use", async () => {
    // Another delivery of the same answer already claimed the row.
    const rows = new TurnApprovalRows([row("responded")], async () => false);
    const { calls, env1 } = await parkThenResumeWith(approveResume(true), rows);
    assert.equal(calls.resumes.length, 0);
    assert.equal(env1.destroyed, 1, "evicted and run cold");
    assert.deepEqual(await calls.turns[1].opts.approvalRows.claimAll(), []);
  });

  it("a redelivered resume after the row was claimed does not answer the gate again", async () => {
    // The first delivery spent the answer (the row is `resolved`).
    const rows = new TurnApprovalRows([row("resolved")], async () => true);
    const { calls } = await parkThenResumeWith(approveResume(true), rows);
    assert.equal(calls.resumes.length, 0);
    assert.deepEqual(await calls.turns[1].opts.approvalRows.claimAll(), []);
  });

  it("a live resume that fails early falls back to cold with the same rows, claimed once", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
      { throws: true },
      { result: { ok: true, output: "cold", stopReason: "complete" } },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    let claimCalls = 0;
    const rows = new TurnApprovalRows([row("responded")], async () => {
      claimCalls += 1;
      return true;
    });
    const result = await runWithKeepalive(approveResume(true), undefined, undefined, {
      ...ctx,
      approvalRows: rows,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(calls.resumes.length, 1, "the live resume was tried once");
    assert.equal(calls.turns.length, 3, "then the turn ran cold");
    const cold = calls.turns[2].opts;
    assert.equal(cold.resume, undefined);
    assert.equal(cold.approvalRows, rows, "the cold attempt shares the turn's rows");
    assert.equal(cold.seededDecisions, undefined, "the cold engine claims from those rows");
    assert.deepEqual(
      (await rows.claimAll()).map((entry) => entry.token),
      ["tc-gate"],
      "the cold gate still gets the person's answer",
    );
    assert.equal(claimCalls, 1, "and the row is claimed once");
  });

  it("a resume for one gate claims only that gate's row; a carried gate keeps its answer", async () => {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-1",
          toolName: "commit",
          extraGates: [
            { permissionId: "perm-2", toolCallId: "tc-2", toolName: "commit" },
          ],
        },
        toolCallIds: ["tc-1", "tc-2"],
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const answered = (token: string) => ({ ...row("responded"), token });
    // The person answered both cards; each answer arrives as its own resume.
    const claims: string[] = [];
    const claimInto = async (token: string) => {
      claims.push(token);
      return true;
    };
    const first = await runWithKeepalive(
      approveResumeMulti(
        [{ toolCallId: "tc-1", approved: true }],
        [{ toolCallId: "tc-1" }, { toolCallId: "tc-2" }],
      ),
      undefined,
      undefined,
      {
        ...ctx,
        approvalRows: new TurnApprovalRows(
          [answered("tc-1"), answered("tc-2")],
          claimInto,
        ),
      },
    );
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(claims, ["tc-1"], "only the resumed gate's row is claimed");
    assert.deepEqual(
      calls.turns[1].opts.seededDecisions,
      [],
      "the live resume seeds no other row into the gate",
    );
    const second = await runWithKeepalive(
      approveResumeMulti(
        [{ toolCallId: "tc-2", approved: true }],
        [{ toolCallId: "tc-1" }, { toolCallId: "tc-2" }],
        [{ toolCallId: "tc-1", approved: true }],
      ),
      undefined,
      undefined,
      {
        ...ctx,
        approvalRows: new TurnApprovalRows([answered("tc-2")], claimInto),
      },
    );
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.deepEqual(claims, ["tc-1", "tc-2"]);
    assert.deepEqual(
      calls.resumes.map((resume) => `${resume.toolCallId}:${resume.reply}`),
      ["tc-1:once", "tc-2:once"],
      "each gate is answered live once, from its own row",
    );
    assert.equal(calls.acquire, 1, "both resumes stayed warm");
  });
});

describe("runWithKeepalive: an approval park from a last-message-only turn", () => {
  // Issue #5638. The playground sends only the new user turn on a normal message, so a gate that
  // parks on turn 2+ records a fingerprint covering ONE user turn — while the approval resume
  // carries the WHOLE transcript (the AI SDK rewrites the gated assistant message in place). The
  // park is compared against the resume's trailing-user-turn slice, which still catches an edit.
  const ATTACHMENT_A = "019a52c2-14c0-7c14-b874-2f5798f9cd21";
  const ATTACHMENT_B = "019a52c2-14c0-7c14-b874-2f5798f9cd22";

  /** Turn 2 as the frontend sends it: the fresh user turn alone, no prior conversation. */
  function turnTwoOnly(content: ChatMessage["content"]): AgentRunRequest {
    return {
      harness: "claude",
      model: "m1",
      sessionId: "s1",
      ...auth,
      messages: [{ role: "user", content }],
    };
  }

  /** The approval resume: turn 1, turn 2, the gated call, and the {approved} envelope. */
  function fullTranscriptResume(tail: ChatMessage["content"]): AgentRunRequest {
    return {
      harness: "claude",
      model: "m1",
      sessionId: "s1",
      ...auth,
      messages: [
        { role: "user", content: "do X" },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-turn1", toolName: "read" },
            {
              type: "tool_result",
              toolCallId: "tc-turn1",
              output: { ok: true },
            },
          ],
        },
        { role: "user", content: tail },
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              toolCallId: "tc-gate",
              output: { approved: true, interactionToken: "tc-gate" },
            },
          ],
        },
      ],
    };
  }

  async function parkThenResume(
    park: AgentRunRequest,
    resume: AgentRunRequest,
  ) {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
      { result: { ok: true, output: "resumed", stopReason: "complete" } },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(park, undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];
    await runWithKeepalive(resume, undefined, undefined, ctx);
    return { calls, env1, ctx };
  }

  it("resumes WARM when the full transcript's trailing turn matches the parked one", async () => {
    const { calls, env1 } = await parkThenResume(
      turnTwoOnly("do Y"),
      fullTranscriptResume("do Y"),
    );
    assert.equal(env1.destroyed, 0, "the parked session was NOT evicted");
    assert.equal(calls.acquire, 1, "no cold re-acquire");
    assert.equal(calls.resumes.length, 1, "the gate was answered live");
    assert.equal(calls.resumes[0].reply, "once");
  });

  it("evicts when the resume's trailing user text was edited", async () => {
    const { calls, env1 } = await parkThenResume(
      turnTwoOnly("do Y"),
      fullTranscriptResume("do Y EDITED"),
    );
    assert.equal(env1.destroyed, 1, "the parked approval session is destroyed");
    assert.equal(calls.acquire, 2, "cold-started a fresh env");
    assert.equal(calls.resumes.length, 0, "no live respondPermission");
  });

  it("evicts when the resume's trailing turn swaps an attachment id", async () => {
    const { calls, env1 } = await parkThenResume(
      turnTwoOnly([
        { type: "text", text: "do Y" },
        { type: "attachment", attachmentId: ATTACHMENT_A },
      ]),
      fullTranscriptResume([
        { type: "text", text: "do Y" },
        { type: "attachment", attachmentId: ATTACHMENT_B },
      ]),
    );
    assert.equal(env1.destroyed, 1, "the parked approval session is destroyed");
    assert.equal(calls.acquire, 2, "cold-started a fresh env");
    assert.equal(calls.resumes.length, 0, "no live respondPermission");
  });
});

describe("runWithKeepalive: approval credential lifecycle", () => {
  const modelConnection = (
    value: string,
  ): NonNullable<AgentRunRequest["modelConnection"]> => ({
    provider: "openai",
    deployment: "direct",
    endpoint: { baseUrl: "https://api.openai.com/v1" },
    credentialMode: "env",
    credentials: [
      {
        binding: { kind: "environment", name: "OPENAI_API_KEY" },
        value,
        usage: "opaque_http",
      },
    ],
  });

  async function parkThenResume(
    resume: AgentRunRequest,
    initial: Partial<AgentRunRequest> = {},
  ) {
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
      { result: { ok: true, output: "resumed", stopReason: "complete" } },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(
      { ...pauseTurn(), ...initial },
      undefined,
      undefined,
      ctx,
    );
    const env1 = calls.acquiredEnvs[0];
    const r2 = await runWithKeepalive(resume, undefined, undefined, ctx);
    return { calls, env1, ctx, r2 };
  }

  it("resumes live when only per-turn callback authorization rotates", async () => {
    const { calls, env1, r2 } = await parkThenResume(
      approveResume(true, {
        toolCallback: {
          endpoint: "https://gateway/tools/call",
          authorization: "fresh-per-turn-bearer",
        },
      }),
      {
        toolCallback: {
          endpoint: "https://gateway/tools/call",
          authorization: "original-per-turn-bearer",
        },
      },
    );
    assert.equal(r2.ok, true);
    assert.equal(
      calls.acquire,
      1,
      "transient auth does not recreate the sandbox",
    );
    assert.equal(env1.destroyed, 0);
    assert.equal(calls.resumes.length, 1, "the parked gate is answered live");
  });

  it("evicts and cold-acquires when a model credential baked into the sandbox rotates", async () => {
    const { calls, env1, r2 } = await parkThenResume(
      approveResume(true, { modelConnection: modelConnection("sk-model-b") }),
      { modelConnection: modelConnection("sk-model-a") },
    );
    assert.equal(r2.ok, true);
    assert.equal(
      env1.destroyed,
      1,
      "the stale credential environment is evicted",
    );
    assert.equal(
      calls.acquire,
      2,
      "the approval request cold-acquires with the new key",
    );
    assert.equal(
      calls.resumes.length,
      0,
      "the stale live gate is never answered",
    );
  });

  it("a changed model without credential rotation still resumes live", async () => {
    const { calls, env1, r2 } = await parkThenResume(
      approveResume(true, { model: "m2" }),
    );
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1);
    assert.equal(env1.destroyed, 0);
    assert.equal(calls.resumes.length, 1);
  });

  it("the repark after a resume keeps the parked secrets hash AND the installed mount lease", async () => {
    // The lease must outlive the reuse horizon (`now + total deadline + skew`, the
    // session coordinator's `requiredValidThroughMs`) or the resume rebuilds cold and
    // this test fails for the wrong reason. Derive it from the real default so a future
    // change to DEFAULT_TOTAL_DEADLINE_MS cannot silently invalidate the setup; the
    // hour of margin keeps the expiring-lease bound from firing either.
    const installedExpiresAt = new Date(
      Date.now() + resolveRunLimits().totalMs + MOUNT_LEASE_SKEW_MS + 3_600_000,
    ).toISOString();
    const { engine, calls } = makeApprovalEngine(
      [
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
          },
          toolCallIds: ["tc-gate"],
        },
        { result: { ok: true, output: "resumed", stopReason: "complete" } },
      ],
      { expiresAt: installedExpiresAt },
    );
    const ctx = makeCtx(engine);
    const paused: AgentRunRequest = {
      ...pauseTurn(),
      modelConnection: modelConnection("baked-at-acquire"),
      toolCallback: {
        endpoint: "https://gateway/tools/call",
        authorization: "original-per-turn-bearer",
      },
    };
    await runWithKeepalive(paused, undefined, undefined, ctx);
    assert.equal(ctx.pool.get(POOL_KEY)!.state, "awaiting_approval");

    // Same baked model credential (a rotated one would rightly evict), but re-minted per-turn
    // callback authorization — transient material the epoch hash deliberately excludes.
    const resume = approveResume(true, {
      modelConnection: modelConnection("baked-at-acquire"),
      toolCallback: {
        endpoint: "https://gateway/tools/call",
        authorization: "re-minted-on-the-resume",
      },
    });
    const r2 = await runWithKeepalive(resume, undefined, undefined, ctx);
    assert.equal(r2.ok, true);
    assert.equal(calls.acquire, 1, "the resume ran on the live environment");

    const parked = ctx.pool.get(POOL_KEY)!;
    assert.equal(
      parked.credentialEpoch.secrets.equals(
        computeCredentialEpoch(paused).secrets,
      ),
      true,
      "the repark keeps the secrets the environment actually baked",
    );
    assert.equal(
      computeCredentialEpoch(resume).secrets.equals(
        parked.credentialEpoch.secrets,
      ),
      true,
      "the re-minted per-turn bearer never enters the baked-credential material",
    );
    assert.equal(
      parked.credentialEpoch.mountExpiresAtMs,
      Date.parse(installedExpiresAt),
      "and the lease still describes the mounted credentials",
    );
  });
});

describe("runWithKeepalive: approval lifecycle edges", () => {
  it("approval TTL expiry destroys the parked session; the next request runs cold", async () => {
    vi.useFakeTimers();
    try {
      const { engine, calls } = makeApprovalEngine([
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
          },
          toolCallIds: ["tc-gate"],
        },
        { result: { ok: true, output: "recovered", stopReason: "complete" } },
      ]);
      const ctx = makeCtx(engine, { approvalTtlMs: 5000 });
      await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
      assert.equal(ctx.pool.get(POOL_KEY)!.state, "awaiting_approval");

      await vi.advanceTimersByTimeAsync(5001);
      assert.equal(
        calls.acquiredEnvs[0].destroyed,
        1,
        "the expired approval park is destroyed",
      );
      assert.equal(ctx.pool.size(), 0);

      const r2 = await runWithKeepalive(
        approveResume(true),
        undefined,
        undefined,
        ctx,
      );
      assert.equal(r2.ok, true);
      assert.equal(
        calls.acquire,
        2,
        "the next request cold-starts (pool missed)",
      );
      assert.equal(
        calls.resumes.length,
        0,
        "the cold decision-map path answers it, not respondPermission",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a client disconnect after the pause frame STILL parks the approval (the human is waiting)", async () => {
    // Slice 1 destroys a disconnected client's session; an approval park is the exception, because
    // the pause happened before the disconnect and the HUMAN who must click is still on the page.
    const { engine, calls } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
    ]);
    const ctx = makeCtx(engine, {}, () => true /* clientGone */);
    const r = await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    assert.equal(r.stopReason, "paused");
    assert.equal(
      calls.acquiredEnvs[0].destroyed,
      0,
      "the approval park ignores clientGone",
    );
    assert.equal(ctx.pool.get(POOL_KEY)!.state, "awaiting_approval");
  });

  it("a second identical approval while the first resume is in flight does not double-respond and does not destroy the in-flight env", async () => {
    const { engine, calls, releaseHold } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
      {
        hold: true,
        result: { ok: true, output: "resumed", stopReason: "complete" },
      },
      { result: { ok: true, output: "cold", stopReason: "complete" } },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];

    // First resume: checks the session OUT of the map (the resume turn owns it) and holds.
    const p1 = runWithKeepalive(approveResume(true), undefined, undefined, ctx);
    await flush();
    assert.equal(
      ctx.pool.get(POOL_KEY),
      undefined,
      "the checked-out session left the map; a racing request misses",
    );

    // A duplicate approval arrives mid-resume: it must NOT answer the parked gate a second
    // time, and it must NOT destroy the environment the resume is executing the tool on.
    await runWithKeepalive(approveResume(true), undefined, undefined, ctx);
    assert.equal(
      env1.destroyed,
      0,
      "the in-flight resume environment stays alive through the racing request",
    );
    releaseHold(1);
    await p1;

    assert.equal(
      calls.resumes.length,
      1,
      "respondPermission-equivalent resume happened exactly once",
    );
    assert.equal(
      calls.turns[2]?.opts?.resume,
      undefined,
      "the duplicate ran as a cold turn, not a second live resume",
    );
    // The duplicate's cold turn completed and parked a NEWER session into the slot; the resumed
    // env must not clobber it — it is destroyed only AFTER its turn finished.
    assert.equal(
      env1.destroyed,
      1,
      "the resumed env is destroyed post-turn (occupied slot), never mid-flight",
    );
    assert.equal(
      ctx.pool.get(POOL_KEY)!.environment,
      calls.acquiredEnvs[1] as unknown as SessionEnvironment,
      "the newer session parked by the duplicate keeps the slot",
    );
  });

  it("a parked prompt rejection while parked evicts the dead session; the next request runs cold", async () => {
    const cap = captureStderr();
    try {
      const { engine, calls } = makeApprovalEngine([
        {
          approvalPause: {
            permissionId: "perm-1",
            toolCallId: "tc-gate",
            toolName: "commit",
          },
          toolCallIds: ["tc-gate"],
        },
        { result: { ok: true, output: "cold", stopReason: "complete" } },
      ]);
      const ctx = makeCtx(engine);
      await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
      assert.equal(ctx.pool.get(POOL_KEY)!.state, "awaiting_approval");

      // The sandbox dies mid-park: the held prompt rejects while the session is parked.
      calls.promptControls[0].reject(new Error("sandbox died mid-park"));
      await flush();
      assert.equal(
        calls.acquiredEnvs[0].destroyed,
        1,
        "the dead parked session is destroyed promptly, not at the approval TTL",
      );
      assert.equal(ctx.pool.size(), 0, "the pool slot is freed");
      assert.ok(
        cap.lines.some((l) => l.includes("parked-prompt-rejected")),
        "the rejection eviction is greppable",
      );

      const r2 = await runWithKeepalive(
        approveResume(true),
        undefined,
        undefined,
        ctx,
      );
      assert.equal(r2.ok, true);
      assert.equal(calls.acquire, 2, "the next request cold-starts");
      assert.equal(calls.resumes.length, 0, "no live resume on a dead park");
    } finally {
      cap.restore();
    }
  });

  it("a prompt rejection AFTER checkout (resume in flight) does nothing (no double-destroy)", async () => {
    const { engine, calls, releaseHold } = makeApprovalEngine([
      {
        approvalPause: {
          permissionId: "perm-1",
          toolCallId: "tc-gate",
          toolName: "commit",
        },
        toolCallIds: ["tc-gate"],
      },
      {
        hold: true,
        result: { ok: true, output: "resumed", stopReason: "complete" },
      },
    ]);
    const ctx = makeCtx(engine);
    await runWithKeepalive(pauseTurn(), undefined, undefined, ctx);
    const env1 = calls.acquiredEnvs[0];

    // The resume checks the session out, then the (already-answered) prompt rejects.
    const p1 = runWithKeepalive(approveResume(true), undefined, undefined, ctx);
    await flush();
    calls.promptControls[0].reject(new Error("late failure"));
    await flush();
    assert.equal(
      env1.destroyed,
      0,
      "the rejection watcher does not touch a checked-out session (the resume owns it)",
    );

    releaseHold(1);
    await p1;
    // The slot stayed empty, so the completed resume reparked; nothing was double-destroyed.
    assert.equal(env1.destroyed, 0);
    assert.equal(ctx.pool.get(POOL_KEY)!.state, "idle");
    assert.equal(calls.resumes.length, 1);
  });
});

// ---------------------------------------------------------------------------- //
// Engine seam: the real park + respondPermission resume mechanics.             //
// ---------------------------------------------------------------------------- //

interface FakeRun {
  id: number;
  handled: any[];
  emitted: AgentEvent[];
  /** Tool-call ids announced but not yet completed (models the real otel toolSpans map). */
  open: Set<string>;
  /** What settleOpenToolCalls settled: the orphaned-sibling record (F-024). */
  settled: Array<{ id: string; message: string }>;
  denied: string[];
  sweeps: Array<{
    message: string;
    isExcluded: (id: string) => boolean;
  }>;
  /** Every `setUsage` / `setTokenDetail` the turn made, in order. */
  usages: unknown[];
  tokenDetails: unknown[];
}

interface PiBatchCall {
  permissionId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  output: string;
}

function pausableHarness(
  opts: { clientTool?: boolean; piBatching?: PiBatchCall[] } = {},
) {
  const calls = {
    permissionReplies: [] as Array<{ id: string; reply: string }>,
    runs: [] as FakeRun[],
    sandboxDestroyed: 0,
    sandboxDisposed: 0,
    sessionDestroyed: 0,
    logs: [] as string[],
    resolvePrompt: undefined as ((value: unknown) => void) | undefined,
    promptCount: 0,
    prompts: [] as any[],
    /** Ordered marks for the settle-before-terminal-record invariant (see the test at the end). */
    journal: [] as string[],
  };
  const captured = {
    onEvent: undefined as ((event: any) => void) | undefined,
    onPermissionRequest: undefined as ((req: any) => void) | undefined,
  };
  const answeredPiBatchPermissions = new Set<string>();
  const emittedPiBatchPermissions = new Set<string>();
  const emitPiBatchGate = (call: PiBatchCall): void => {
    if (emittedPiBatchPermissions.has(call.permissionId)) return;
    emittedPiBatchPermissions.add(call.permissionId);
    captured.onEvent?.({
      payload: {
        update: {
          sessionUpdate: "tool_call",
          toolCallId: call.toolCallId,
          title: call.toolName,
          rawInput: call.args,
        },
      },
    });
    captured.onPermissionRequest?.({
      id: call.permissionId,
      availableReplies: ["once", "reject"],
      toolCall: {
        toolCallId: call.toolCallId,
        name: call.toolName,
        rawInput: call.args,
      },
    });
  };
  const emitPiBatchResults = (): void => {
    for (const call of opts.piBatching ?? []) {
      captured.onEvent?.({
        payload: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: call.toolCallId,
            status: "completed",
            content: call.output,
          },
        },
      });
    }
    calls.resolvePrompt?.({
      stopReason: "complete",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
  };

  const session = {
    id: "session-1",
    onEvent(handler: (event: any) => void) {
      captured.onEvent = handler;
    },
    onPermissionRequest(handler: (req: any) => void) {
      captured.onPermissionRequest = handler;
    },
    async respondPermission(id: string, reply: string) {
      calls.permissionReplies.push({ id, reply });
      const batch = opts.piBatching;
      if (!batch || reply !== "once") return;
      const index = batch.findIndex((call) => call.permissionId === id);
      if (index < 0) return;
      answeredPiBatchPermissions.add(id);
      // Pi resolves every approval hook before executing any call in the parallel batch.
      if (index + 1 < batch.length) {
        queueMicrotask(() => emitPiBatchGate(batch[index + 1]));
      } else if (answeredPiBatchPermissions.size === batch.length) {
        queueMicrotask(emitPiBatchResults);
      }
    },
    prompt(blocks: any) {
      calls.promptCount += 1;
      calls.prompts.push(blocks);
      // Stays pending (Claude never resolves prompt on an unanswered gate) until the test resolves
      // it — modelling the ORIGINAL prompt continuing after the parked gate is answered.
      return new Promise((resolve) => {
        calls.resolvePrompt = resolve;
        const firstPiBatchCall = opts.piBatching?.[0];
        if (firstPiBatchCall) {
          queueMicrotask(() => emitPiBatchGate(firstPiBatchCall));
        }
      });
    },
  };

  const sandbox = {
    async createSession(_opts: any) {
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
      open: new Set<string>(),
      settled: [],
      sweeps: [],
      start() {},
      // Track open tool calls the way the real otel run does, so settleOpenToolCalls is
      // meaningful: a tool_call opens an id, a completed/failed tool_call_update closes it.
      handleUpdate(update: any) {
        run.handled.push(update);
        const kind = update?.sessionUpdate;
        if (kind === "tool_call" && typeof update.toolCallId === "string") {
          run.open.add(update.toolCallId);
        }
        if (
          kind === "tool_call_update" &&
          (update.status === "completed" || update.status === "failed")
        ) {
          run.open.delete(update.toolCallId);
        }
      },
      emitEvent(event: AgentEvent) {
        run.emitted.push(event);
      },
      // Like the real tracer: the stream's usage until the engine sets the final one.
      usage() {
        return (
          (run.usages.findLast((usage) => usage) as any) ?? {
            input: 0,
            output: 0,
            total: 0,
            cost: 0,
          }
        );
      },
      usages: [] as unknown[],
      setUsage(usage: unknown) {
        run.usages.push(usage);
      },
      tokenDetails: [] as unknown[],
      setTokenDetail(rows: unknown) {
        run.tokenDetails.push(rows);
      },
      finish() {
        // The real otel hands the terminal `done` straight to its sink here.
        calls.journal.push("done");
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
      settleOpenToolCalls(
        isExcluded: (id: string) => boolean,
        message: string,
      ) {
        run.sweeps.push({ message, isExcluded });
        for (const id of [...run.open]) {
          if (isExcluded(id)) continue;
          run.open.delete(id);
          run.settled.push({ id, message });
        }
      },
      openToolCallIds() {
        return [...run.open];
      },
      wasForceSettled(toolCallId: string) {
        return run.settled.some((entry) => entry.id === toolCallId);
      },
      denied: [] as string[],
      markToolCallDenied(id: string | undefined) {
        if (id) run.denied.push(id);
      },
      traceId() {
        return "trace-1";
      },
    };
    calls.runs.push(run);
    return run;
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
    probeCapabilities: async () =>
      ({
        source: "probed",
        capabilities: {
          mcpTools: true,
          toolCalls: true,
          usage: true,
          streamingDeltas: true,
        },
      }) as any,
    applyModel: async (_session, model) => model ?? "resolved-model",
    createOtel: (() => makeRun()) as any,
    startToolRelay: (() => ({ stop: async () => {} })) as any,
    localRelayHost: (() => "local-relay-host") as any,
    sandboxRelayHost: (() => "sandbox-relay-host") as any,
    // A permission gate pends approval (needs a human); a client-tool gate pends via onClientTool.
    responderFactory: () => ({
      async onPermission() {
        return { kind: "pendingApproval" } as const;
      },
      async onClientTool() {
        return opts.clientTool
          ? ({ kind: "pendingApproval" } as const)
          : ({ kind: "deny" } as const);
      },
    }),
  };

  return { calls, deps, captured };
}

const engineReq: AgentRunRequest = {
  harness: "claude",
  messages: [{ role: "user", content: "do X" }],
};

const codexEngineReq: AgentRunRequest = {
  harness: "codex",
  harnessMode: "agent",
  messages: [{ role: "user", content: "do X" }],
};

function updateEvent(update: Record<string, unknown>) {
  return { payload: { update } };
}

describe("runTurn: real approval park + respondPermission resume", () => {
  it("a user Stop (signal abort) ends the turn cleanly as cancelled, not an error", async () => {
    const { deps } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;

    // A turn is in flight; the user hits Stop → the control-plane cancel drops the alive lock →
    // the heartbeat aborts the run signal (the fake harness prompt stays pending, as a severed
    // fetch would). The turn must resolve to a CLEAN cancel, not fall through to the error catch.
    const controller = new AbortController();
    const p = runTurn(acquired.env, engineReq, undefined, controller.signal, {
      approvalParkMode: true,
    });
    await flush();
    controller.abort();
    const r = await p;

    assert.equal(r.ok, true, "a clean cancel is not an error");
    assert.equal(r.stopReason, "cancelled");
  });

  it("returns the original Pi trace id when an approval resume has a new runner trace", async () => {
    const { deps } = pausableHarness();
    const request: AgentRunRequest = {
      harness: "pi_core",
      messages: [{ role: "user", content: "approve" }],
      context: {
        propagation: {
          traceparent:
            "00-22222222222222222222222222222222-3333333333333333-01",
        },
      },
    };
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    acquired.env.piTraceExport = {
      publishControl: async () => true,
      updatePlatformAuthorization() {},
      traceId: () => "11111111111111111111111111111111",
      emitMissingBatchFallback: async () => {},
      finish: async () => ({ pickedUpBatches: 1, exportedBatches: 1 }),
      teardown: async () => {},
    };

    const result = await runTurn(acquired.env, request, undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-pi",
            reply: "once",
            toolCallId: "tool-pi",
            toolName: "edit",
            args: {},
            interactionToken: "tool-pi",
            promptPromise: Promise.resolve({ stopReason: "complete" }),
          },
        ],
        carriedForward: [],
      },
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.traceId, "11111111111111111111111111111111");
  });

  it("emits the missing-batch fallback when a parked Pi environment is evicted", async () => {
    const { deps } = pausableHarness();
    const request: AgentRunRequest = {
      harness: "pi_core",
      messages: [{ role: "user", content: "approve" }],
    };
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const journal: string[] = [];
    acquired.env.piTraceExport = {
      publishControl: async () => true,
      updatePlatformAuthorization() {},
      traceId: () => "11111111111111111111111111111111",
      emitMissingBatchFallback: async () => {
        journal.push("fallback");
      },
      finish: async () => {
        journal.push("finish");
        return { pickedUpBatches: 0, exportedBatches: 0 };
      },
      teardown: async () => {},
    };

    await acquired.env.destroy({ reason: "capacity-eviction" });

    assert.deepEqual(journal, ["finish", "fallback"]);
  });

  it("parks a Claude ACP gate (session alive), then answers it live and streams the continuation", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    // Turn 1: the prompt runs, a Claude ACP permission gate fires, the turn pauses.
    const p1 = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate",
        title: "commit",
        rawInput: { message: "hi" },
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: {
        toolCallId: "tc-gate",
        name: "commit",
        rawInput: { message: "hi" },
      },
    });
    await flush();
    const r1 = await p1;

    assert.equal(r1.stopReason, "paused");
    assert.ok(env.parkedApproval, "the parked approval was recorded");
    assert.equal(env.parkedApproval!.gateType, "claude-acp-permission");
    assert.equal(env.parkedApproval!.permissionId, "perm-1");
    assert.equal(env.parkedApproval!.toolCallId, "tc-gate");
    assert.ok(
      env.parkedApproval!.promptPromise,
      "the held prompt promise is captured",
    );
    assert.deepEqual(env.lastTurnToolCallIds, ["tc-gate"]);
    assert.equal(
      calls.sessionDestroyed,
      0,
      "the parked session is NOT destroyed",
    );
    assert.equal(calls.sandboxDestroyed, 0);

    // Turn 2 (resume): the dispatch cleared the sink; answer the parked gate live.
    env.clearTurn();
    const held = env.parkedApproval!.promptPromise!;
    const p2 = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-1",
            reply: "once",
            toolCallId: "tc-gate",
            toolName: "commit",
            args: { message: "hi" },
            interactionToken: "tc-gate",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    assert.deepEqual(
      calls.permissionReplies,
      [{ id: "perm-1", reply: "once" }],
      "the gate was answered on the live session exactly once",
    );

    // The resumed tool completes: its update streams to the NEW run (pausedToolCallIds cleared).
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-gate",
        status: "completed",
        content: "committed",
      }),
    );
    // The held ORIGINAL prompt now resolves (the tool ran with its original args).
    calls.resolvePrompt!({
      stopReason: "complete",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const r2 = await p2;

    assert.equal(r2.ok, true);
    assert.equal(r2.stopReason, "complete");
    assert.equal(
      calls.promptCount,
      1,
      "no new prompt was sent; the original continued",
    );
    assert.equal(
      env.parkedApproval,
      undefined,
      "the consumed approval was reset",
    );
    assert.equal(
      calls.sessionDestroyed,
      0,
      "the live session was reused, never destroyed",
    );

    const run2 = calls.runs[1];
    assert.ok(
      run2.handled.some(
        (u: any) =>
          u.sessionUpdate === "tool_call" && u.toolCallId === "tc-gate",
      ),
      "the resume seeded the parked tool call into the new run's trace",
    );
    assert.ok(
      run2.handled.some(
        (u: any) =>
          u.sessionUpdate === "tool_call_update" && u.toolCallId === "tc-gate",
      ),
      "the post-resume tool_call_update streamed (not suppressed) into the new run",
    );

    assert.deepEqual(
      run2.emitted.filter((event) => event.type === "interaction_response"),
      [
        {
          type: "interaction_response",
          id: "tc-gate",
          kind: "user_approval",
          payload: { toolCallId: "tc-gate", approved: true },
        },
      ],
    );

    await env.destroy();
  });

  it("settles a parked denial before sending a fresh prompt to session.prompt", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate",
        title: "commit",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate", name: "commit", rawInput: {} },
    });
    await flush();
    await firstTurn;

    const parked = env.parkedApproval!;
    const resolveOriginalPrompt = calls.resolvePrompt!;
    env.clearTurn();
    const freshText = "What was the codeword I gave you?";
    const freshRequest: AgentRunRequest = {
      ...engineReq,
      messages: [{ role: "user", content: freshText }],
    };
    const secondTurn = runTurn(
      env,
      freshRequest,
      undefined,
      undefined,
      {
        approvalParkMode: true,
        continuation: true,
        settleApprovalsThenPrompt: {
          decisions: [
            {
              permissionId: parked.permissionId,
              reply: "reject",
              toolCallId: parked.toolCallId,
              toolName: parked.toolName,
              args: parked.args,
              interactionToken: parked.interactionToken,
              promptPromise: parked.promptPromise,
            },
          ],
        },
      },
    );
    for (let i = 0; i < 20 && calls.permissionReplies.length === 0; i += 1) {
      await flush();
    }
    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-1", reply: "reject" },
    ]);

    resolveOriginalPrompt({
      stopReason: "complete",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    for (let i = 0; i < 20 && calls.promptCount < 2; i += 1) await flush();
    assert.equal(calls.promptCount, 2, "the fresh text became a new prompt");
    assert.deepEqual(calls.prompts[1], [{ type: "text", text: freshText }]);
    calls.resolvePrompt!({
      stopReason: "complete",
      usage: { inputTokens: 1, outputTokens: 1 },
    });

    const result = await secondTurn;
    assert.equal(result.ok, true);
    assert.equal(result.stopReason, "complete");
    await env.destroy();
  });

  it("a Stop during the fresh message's image write does not release the approved tool", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    Object.assign(env.sandbox as object, {
      // The harness answers the cancel by settling the held prompt, as Claude does.
      cancelSession: async () => {
        calls.resolvePrompt?.({ stopReason: "cancelled" });
      },
      attachmentFiles: {
        exists: async () => false,
        materialize: () => {
          writeStarted();
          return new Promise(() => {});
        },
      },
    });

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate", name: "commit", rawInput: {} },
    });
    await flush();
    await firstTurn;

    const parked = env.parkedApproval!;
    env.clearTurn();
    const controller = new AbortController();
    const secondTurn = runTurn(
      env,
      {
        ...engineReq,
        modelCapabilities: { inputModalities: ["text"] },
        messages: [
          {
            role: "user",
            content: [
              { type: "image", uri: "data:image/png;base64,AQID" },
              { type: "text", text: "and look at this" },
            ],
          },
        ],
      },
      undefined,
      controller.signal,
      {
        approvalParkMode: true,
        continuation: true,
        settleApprovalsThenPrompt: {
          decisions: [
            {
              permissionId: parked.permissionId,
              reply: "once",
              toolCallId: parked.toolCallId,
              toolName: parked.toolName,
              args: parked.args,
              interactionToken: parked.interactionToken,
              promptPromise: parked.promptPromise,
            },
          ],
        },
      },
    );
    await started;
    controller.abort(USER_STOP_ABORT_REASON);

    const result = await secondTurn;
    assert.equal(result.ok, true);
    assert.equal(result.stopReason, "cancelled");
    assert.deepEqual(calls.permissionReplies, []);
    assert.equal(calls.promptCount, 1);
    // The harness never saw the new message, so its session is not kept.
    assert.equal(result.cancelSettled, false);
    await env.destroy();
  });

  it("pauses when the harness re-gates after a denial instead of hanging on the old prompt", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate", name: "commit", rawInput: {} },
    });
    await flush();
    await firstTurn;

    const parked = env.parkedApproval!;
    env.clearTurn();
    const secondTurn = runTurn(
      env,
      { ...engineReq, messages: [{ role: "user", content: "try another way" }] },
      undefined,
      undefined,
      {
        approvalParkMode: true,
        continuation: true,
        settleApprovalsThenPrompt: {
          decisions: [
            {
              permissionId: parked.permissionId,
              reply: "reject",
              toolCallId: parked.toolCallId,
              toolName: parked.toolName,
              args: parked.args,
              interactionToken: parked.interactionToken,
              promptPromise: parked.promptPromise,
            },
          ],
        },
      },
    );
    for (let i = 0; i < 20 && calls.permissionReplies.length === 0; i += 1) {
      await flush();
    }
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-regated", name: "deploy", rawInput: {} },
    });

    const result = await secondTurn;
    assert.equal(result.ok, true);
    assert.equal(result.stopReason, "paused");
    assert.equal(
      calls.promptCount,
      1,
      "the fresh prompt was not sent behind a new gate",
    );
    assert.equal(env.parkedApproval?.toolCallId, "tc-regated");
    await env.destroy();
  }, 1_000);

  it("creates a durable gate row without workflow context, and a live resume does not transition the claimed row again", async () => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        posted.push({
          url: String(input),
          body: JSON.parse(init?.body as string) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

    try {
      const { calls, deps, captured } = pausableHarness();
      deps.hydrateHarnessSessionFromDurable = async () => {};
      const noWorkflowRequest: AgentRunRequest = {
        ...engineReq,
        ...auth,
        sessionId: "sess-no-workflow",
        turnId: "turn-no-workflow-start",
      };
      const acquired = await acquireEnvironment(noWorkflowRequest, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;

      const firstTurn = runTurn(env, noWorkflowRequest, undefined, undefined, {
        approvalParkMode: true,
      });
      await flush();
      captured.onEvent!(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "tc-no-workflow",
          title: "commit",
          rawInput: { message: "hi" },
        }),
      );
      captured.onPermissionRequest!({
        id: "perm-no-workflow",
        availableReplies: ["once", "reject"],
        toolCall: {
          toolCallId: "tc-no-workflow",
          name: "commit",
          rawInput: { message: "hi" },
        },
      });
      const paused = await firstTurn;
      assert.equal(paused.stopReason, "paused");
      await flush();

      const createCall = posted.find(({ url }) =>
        url.endsWith("/sessions/interactions/"),
      );
      assert.ok(createCall);
      assert.equal(createCall.body["session_id"], "sess-no-workflow");
      assert.equal(createCall.body["turn_id"], "turn-no-workflow-start");
      const createData = createCall.body["data"] as Record<string, unknown>;
      assert.equal("references" in createData, false);
      // The row's `token` is the permission gate's id; `tool_call_id` is the harness's id for the
      // gated call. An answer built from this row alone needs the latter (issue #5593).
      assert.equal(createCall.body["token"], "perm-no-workflow");
      assert.deepEqual(createData["request"], {
        tool: "commit",
        args: { message: "hi" },
        tool_call_id: "tc-no-workflow",
      });

      const parked = env.parkedApprovals.get("tc-no-workflow");
      assert.ok(parked);
      assert.ok(parked.promptPromise);
      env.clearTurn();
      const resumedTurn = runTurn(
        env,
        approveResume(true, {
          sessionId: "sess-no-workflow",
          turnId: "turn-no-workflow-resume",
        }),
        undefined,
        undefined,
        {
          approvalParkMode: true,
          resume: {
            decisions: [
              {
                permissionId: parked.permissionId,
                reply: "once",
                toolCallId: parked.toolCallId,
                toolName: parked.toolName,
                args: parked.args,
                interactionToken: parked.interactionToken,
                promptPromise: parked.promptPromise,
              },
            ],
            carriedForward: [],
          },
        },
      );
      for (
        let attempt = 0;
        attempt < 10 &&
        !posted.some(({ url }) =>
          url.endsWith("/sessions/interactions/transition"),
        );
        attempt += 1
      ) {
        await flush();
      }

      // The coordinator claimed the row (`responded` to `resolved`) before it handed this
      // decision in, and the claim keeps the person's stored resolution. The live resume posts no
      // second transition, which would only answer 404 on a terminal row.
      assert.equal(
        posted.some(({ url }) => url.endsWith("/sessions/interactions/transition")),
        false,
        JSON.stringify({ posted, permissionReplies: calls.permissionReplies }),
      );
      assert.deepEqual(calls.permissionReplies.map((reply) => reply.reply), ["once"]);

      captured.onEvent!(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "tc-no-workflow",
          status: "completed",
          content: "committed",
        }),
      );
      calls.resolvePrompt!({
        stopReason: "complete",
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const resumed = await resumedTurn;
      assert.equal(resumed.ok, true);
      await env.destroy();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("writes no verdict it read from message text onto a row", async () => {
    // A request carries an approval envelope for a row that no person answered (the row is still
    // `pending`, so the turn's rows hold nothing for it). The turn ends without any gate for it.
    // The runner must not settle that row with the envelope's verdict: that would record an
    // approval nobody gave. Only the person's answer (the respond route) moves the row.
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        posted.push({
          url: String(input),
          body: JSON.parse(init?.body as string) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

    try {
      const { calls, deps } = pausableHarness();
      deps.hydrateHarnessSessionFromDurable = async () => {};
      const coldResume: AgentRunRequest = {
        harness: "claude",
        model: "m1",
        sessionId: "sess-orphan",
        turnId: "turn-cold-replay",
        ...auth,
        messages: [
          { role: "user", content: "do X" },
          {
            role: "assistant",
            content: [
              { type: "tool_call", toolCallId: "tc-gate", toolName: "commit" },
            ],
          },
          {
            role: "assistant",
            content: [
              {
                type: "tool_result",
                toolCallId: "tc-gate",
                toolName: "commit",
                output: { approved: true, interactionToken: "tok-orphan" },
              },
            ],
          },
        ],
      };
      const acquired = await acquireEnvironment(coldResume, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;

      // No `resume` opts and NO permission request: exactly a cold replay whose agent proceeds.
      const turn = runTurn(env, coldResume, undefined, undefined, {
        approvalParkMode: true,
      });
      await flush();
      calls.resolvePrompt!({
        stopReason: "complete",
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const result = await turn;
      assert.equal(result.ok, true);
      assert.notEqual(result.stopReason, "paused");
      for (
        let attempt = 0;
        attempt < 10 &&
        !posted.some(({ url }) =>
          url.endsWith("/sessions/interactions/transition"),
        );
        attempt += 1
      ) {
        await flush();
      }

      const settled = posted.filter(({ url }) =>
        url.endsWith("/sessions/interactions/transition"),
      );
      assert.deepEqual(settled, [], "no row is written from the message text");
      await env.destroy();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("a re-raised gate takes nothing from an envelope that no stored answer backs", async () => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        posted.push({
          url: String(input),
          body: JSON.parse(init?.body as string) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

    try {
      const { calls, deps, captured } = pausableHarness();
      deps.hydrateHarnessSessionFromDurable = async () => {};
      const coldResume: AgentRunRequest = {
        harness: "claude",
        model: "m1",
        sessionId: "sess-once",
        turnId: "turn-cold-regate",
        ...auth,
        messages: [
          { role: "user", content: "do X" },
          {
            role: "assistant",
            content: [
              {
                type: "tool_call",
                toolCallId: "tc-gate",
                toolName: "commit",
                input: { message: "hi" },
              },
            ],
          },
          {
            role: "assistant",
            content: [
              {
                type: "tool_result",
                toolCallId: "tc-gate",
                toolName: "commit",
                input: { message: "hi" },
                output: { approved: true, interactionToken: "tok-once" },
              },
            ],
          },
        ],
      };
      const acquired = await acquireEnvironment(coldResume, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;

      const turn = runTurn(env, coldResume, undefined, undefined, {
        approvalParkMode: true,
      });
      await flush();
      // The harness re-raises the same call. The envelope says approved, but no person answered
      // the row, so the gate has no decision: it shows the card instead of running the call.
      captured.onPermissionRequest!({
        id: "perm-regate",
        availableReplies: ["once", "reject"],
        toolCall: {
          toolCallId: "tc-gate",
          name: "commit",
          rawInput: { message: "hi" },
        },
      });
      await flush();
      calls.resolvePrompt!({
        stopReason: "complete",
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const result = await turn;
      assert.equal(result.ok, true);
      for (let attempt = 0; attempt < 10; attempt += 1) await flush();

      assert.equal(result.stopReason, "paused", "the gate shows the card again");
      assert.deepEqual(
        calls.permissionReplies.filter((reply) => reply.reply === "once"),
        [],
        "the call does not run on the envelope",
      );
      assert.deepEqual(
        posted
          .filter(({ url }) => url.endsWith("/sessions/interactions/transition"))
          .filter(({ body }) => body["token"] === "tok-once"),
        [],
        "and the row is not settled from the envelope",
      );
      await env.destroy();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves a denied call failed frame while a sibling gate is carried", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    for (const [toolCallId, title] of [
      ["tc-denied", "commit"],
      ["tc-carried", "deploy"],
    ]) {
      captured.onEvent!(
        updateEvent({ sessionUpdate: "tool_call", toolCallId, title }),
      );
    }
    captured.onPermissionRequest!({
      id: "perm-denied",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-denied", name: "commit", rawInput: {} },
    });
    captured.onPermissionRequest!({
      id: "perm-carried",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-carried", name: "deploy", rawInput: {} },
    });
    await firstTurn;

    const answered = env.parkedApprovals.get("tc-denied")!;
    const carried = env.parkedApprovals.get("tc-carried")!;
    env.clearTurn();
    const resumeTurn = runTurn(
      env,
      approveResume(false),
      undefined,
      undefined,
      {
        approvalParkMode: true,
        resume: {
          decisions: [
            {
              permissionId: answered.permissionId,
              reply: "reject",
              toolCallId: answered.toolCallId,
              toolName: answered.toolName,
              args: answered.args,
              interactionToken: answered.interactionToken,
              promptPromise: answered.promptPromise,
            },
          ],
          carriedForward: [carried],
        },
      },
    );
    for (let i = 0; i < 5 && !env.currentTurn?.pause.active; i += 1) {
      await Promise.resolve();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-denied",
        status: "failed",
        content: "user denied",
      }),
    );
    const result = await resumeTurn;

    assert.equal(result.stopReason, "paused");
    const run = calls.runs[1];
    assert.deepEqual(run.denied, ["tc-denied"]);
    assert.equal(
      run.handled.some(
        (update) =>
          update.toolCallId === "tc-denied" && update.status === "failed",
      ),
      true,
      "the authoritative denial frame must reach the tracer",
    );
    assert.equal(
      run.settled.some(({ id }) => id === "tc-denied"),
      false,
      "the deferred sentinel must not replace a denial",
    );

    await env.destroy();
  });

  it("carries an unanswered gate through a partial resume without settling it", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    for (const [toolCallId, title] of [
      ["tc-g1", "commit"],
      ["tc-g2", "deploy"],
    ]) {
      captured.onEvent!(
        updateEvent({ sessionUpdate: "tool_call", toolCallId, title }),
      );
    }
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-g1", name: "commit", rawInput: {} },
    });
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-g2", name: "deploy", rawInput: {} },
    });
    await firstTurn;

    const answered = env.parkedApprovals.get("tc-g1")!;
    const carried = env.parkedApprovals.get("tc-g2")!;
    env.clearTurn();
    const resumeTurn = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: answered.permissionId,
            reply: "once",
            toolCallId: answered.toolCallId,
            toolName: answered.toolName,
            args: answered.args,
            interactionToken: answered.interactionToken,
            promptPromise: answered.promptPromise,
          },
        ],
        carriedForward: [carried],
      },
    });
    // The resume holds the pause OPEN until the freshly-approved execution closes (issue
    // #5907): answer lands first, then the harness streams the real completion, and only
    // then does the carried sibling re-arm the pause. Deliver the frames in that order.
    for (let i = 0; i < 20 && calls.permissionReplies.length === 0; i += 1) {
      await flush();
    }
    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-1", reply: "once" },
    ]);
    assert.equal(
      env.currentTurn?.pause.active,
      false,
      "the carried sibling must not re-park before the answered execution's closure window",
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-g2",
        status: "completed",
        content: "must stay suppressed",
      }),
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-g1",
        status: "completed",
        content: "answered result",
      }),
    );
    for (let i = 0; i < 20 && !env.currentTurn?.pause.active; i += 1) {
      await flush();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    const result = await resumeTurn;

    assert.equal(result.stopReason, "paused");
    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-1", reply: "once" },
    ]);
    assert.deepEqual([...env.parkedApprovals.keys()], ["tc-g2"]);
    assert.equal(env.approvalGateCount, 1);
    const run = calls.runs[1];
    // The answered gate's REAL result must survive the carried sibling's re-park — the
    // assertion issue #5907 found missing: before the ordering fix the pause destroyed the
    // session first and this frame was replaced with APPROVED_EXECUTION_RESULT_UNKNOWN.
    assert.equal(
      run.handled.some(
        (update) =>
          update.toolCallId === "tc-g1" &&
          update.status === "completed" &&
          update.content === "answered result",
      ),
      true,
      "the answered gate's real completion must reach the tracer",
    );
    assert.equal(
      run.settled.some((entry) => entry.id === "tc-g1"),
      false,
      "no sentinel may replace the answered gate's real result",
    );
    assert.equal(
      run.handled.some((update) => update.toolCallId === "tc-g2"),
      false,
      "carried gate frames stay suppressed",
    );
    assert.equal(
      run.sweeps.every((sweep) => sweep.isExcluded("tc-g2")),
      true,
      "every sentinel sweep spares the carried gate",
    );
    assert.equal(
      run.settled.some((entry) => entry.id === "tc-g2"),
      false,
      "the carried gate receives no sentinel",
    );

    await env.destroy();
  });

  it("holds the carried sibling's re-park open until the approved execution reports its result", async () => {
    // The live shape of issue #5907: the freshly-approved execution reports its result a few
    // ticks after the answer, and it only gets OBSERVED while the turn's closure window is
    // open. Before the ordering fix, the carried sibling's re-park fired synchronously after
    // the answer batch — before the race, before any window — and the settle replaced the
    // real result with APPROVED_EXECUTION_RESULT_UNKNOWN. This test delivers the completion
    // only while the pause has not yet re-armed — red before the fix, green after.
    const { calls, deps, captured } = pausableHarness();
    // A short per-call closure bound so the red state fails fast instead of hanging.
    deps.resolveRunLimits = () => ({
      totalMs: 1_000_000,
      idleMs: 500_000,
      ttfbMs: 500_000,
      toolCallMs: 50,
    });
    deps.createRunLimits = () => ({
      onTrip() {},
      noteToolCallStart() {},
      noteToolCallEnd() {},
      noteProgress() {},
      notePaused() {},
      dispose() {},
    });
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    for (const [toolCallId, title] of [
      ["tc-g1", "commit"],
      ["tc-g2", "deploy"],
    ]) {
      captured.onEvent!(
        updateEvent({ sessionUpdate: "tool_call", toolCallId, title }),
      );
    }
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-g1", name: "commit", rawInput: {} },
    });
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-g2", name: "deploy", rawInput: {} },
    });
    await firstTurn;

    const answered = env.parkedApprovals.get("tc-g1")!;
    const carried = env.parkedApprovals.get("tc-g2")!;
    env.clearTurn();
    const resumeTurn = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: answered.permissionId,
            reply: "once",
            toolCallId: answered.toolCallId,
            toolName: answered.toolName,
            args: answered.args,
            interactionToken: answered.interactionToken,
            promptPromise: answered.promptPromise,
          },
        ],
        carriedForward: [carried],
      },
    });
    for (let i = 0; i < 20 && calls.permissionReplies.length === 0; i += 1) {
      await flush();
    }
    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-1", reply: "once" },
    ]);
    // The approved execution takes two ticks to report — and its report is only
    // observed while the re-park has not yet fired (the closure window the fix opens).
    setImmediate(() => {
      setImmediate(() => {
        if (env.currentTurn?.pause.active) return;
        captured.onEvent!(
          updateEvent({
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-g1",
            status: "completed",
            content: "real output",
          }),
        );
      });
    });
    const result = await resumeTurn;

    assert.equal(result.stopReason, "paused");
    const run = calls.runs[1];
    assert.equal(
      run.handled.some(
        (update) =>
          update.toolCallId === "tc-g1" &&
          update.status === "completed" &&
          update.content === "real output",
      ),
      true,
      "the approved execution's real completion must land inside the pre-park closure window",
    );
    assert.equal(
      run.settled.some((entry) => entry.id === "tc-g1"),
      false,
      "the deferred sentinel must not replace the approved execution's result",
    );
    assert.deepEqual(
      [...env.parkedApprovals.keys()],
      ["tc-g2"],
      "the carried gate still re-parks",
    );

    await env.destroy();
  });

  it("excludes an allowed execution from both pause sweeps", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-approved",
        title: "commit",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-approved",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-approved", name: "commit" },
    });
    await firstTurn;

    const held = env.parkedApproval!.promptPromise!;
    env.clearTurn();
    const resumeTurn = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-approved",
            reply: "once",
            toolCallId: "tc-approved",
            toolName: "commit",
            args: {},
            interactionToken: "tc-approved",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate-2",
        title: "deploy",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate-2", name: "deploy" },
    });
    for (let i = 0; i < 5 && !env.currentTurn?.pause.active; i += 1) {
      await Promise.resolve();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-approved",
        status: "in_progress",
      }),
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-approved",
        status: "completed",
        content: "real result",
      }),
    );
    await resumeTurn;

    const run = calls.runs[1];
    const deferredSweeps = run.sweeps.filter(
      (sweep) => sweep.message === TOOL_NOT_EXECUTED_PAUSED,
    );
    assert.ok(deferredSweeps.length >= 2);
    assert.equal(
      deferredSweeps.every((sweep) => sweep.isExcluded("tc-approved")),
      true,
    );
    assert.equal(
      run.settled.some(
        (entry) =>
          entry.id === "tc-approved" &&
          entry.message === TOOL_NOT_EXECUTED_PAUSED,
      ),
      false,
    );

    await env.destroy();
  });

  it("stops waiting for an approved execution's closure when a runner shutdown cancels the paused turn", async () => {
    // A paused turn waits for each open allowed execution to close, up to the per-call bound.
    // A shutdown has a much shorter release budget. Before the fix the wait ignored the shutdown
    // abort, so the turn sat on the full bound: this test then fails on the vitest timeout.
    const { calls, deps, captured } = pausableHarness();
    deps.resolveRunLimits = () => ({
      totalMs: 1_000_000,
      idleMs: 500_000,
      ttfbMs: 500_000,
      toolCallMs: 600_000,
    });
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-approved",
        title: "commit",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-approved",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-approved", name: "commit" },
    });
    await firstTurn;

    const held = env.parkedApproval!.promptPromise!;
    env.clearTurn();
    const controller = new AbortController();
    const resumeTurn = runTurn(env, approveResume(true), undefined, controller.signal, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-approved",
            reply: "once",
            toolCallId: "tc-approved",
            toolName: "commit",
            args: {},
            interactionToken: "tc-approved",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate-2",
        title: "deploy",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate-2", name: "deploy" },
    });
    for (let i = 0; i < 5 && !env.currentTurn?.pause.active; i += 1) {
      await Promise.resolve();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    // `tc-approved` never closes. Let the terminalization reach its closure wait, then let the
    // shutdown cancel the turn while it waits.
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort(RUNNER_SHUTDOWN_ABORT_REASON);
    const result = await resumeTurn;

    assert.equal(result.stopReason, "cancelled", "the cancelled-turn cleanup ran");
    const run = calls.runs[1];
    assert.equal(
      run.settled.some(
        (entry) =>
          entry.id === "tc-approved" &&
          entry.message === APPROVED_EXECUTION_RESULT_UNKNOWN,
      ),
      true,
      "the unclosed execution is settled as unknown, as when its bound expires",
    );
    assert.deepEqual(
      run.emitted.filter((event) => event.type === "error"),
      [{ type: "error", message: RUNNER_RESTARTING_MESSAGE, code: "execution_lost" }],
      "the turn ends with the restart error, not as a Stop",
    );

    await env.destroy();
  });

  it("records an approved completion that arrives after a sibling pause", async () => {
    const { deps, captured } = pausableHarness();
    deps.createOtel = createSandboxAgentOtel as any;
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-approved",
        title: "commit",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-approved",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-approved", name: "commit" },
    });
    await firstTurn;

    const held = env.parkedApproval!.promptPromise!;
    env.clearTurn();
    const resumeTurn = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-approved",
            reply: "once",
            toolCallId: "tc-approved",
            toolName: "commit",
            args: {},
            interactionToken: "tc-approved",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate-2",
        title: "deploy",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate-2", name: "deploy" },
    });
    for (let i = 0; i < 5 && !env.currentTurn?.pause.active; i += 1) {
      await Promise.resolve();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-approved",
        status: "completed",
        content: "approved call completed",
      }),
    );
    const result = await resumeTurn;

    assert.equal(result.ok, true);
    if (!result.ok) return;
    const approvedResults = result.events?.filter(
      (event) => event.type === "tool_result" && event.id === "tc-approved",
    );
    assert.deepEqual(approvedResults, [
      {
        type: "tool_result",
        id: "tc-approved",
        output: "approved call completed",
        isError: false,
      },
    ]);

    await env.destroy();
  });

  it("replays the concurrent-approval incident with deferred closure and exactly-once real results", async () => {
    const { calls, deps, captured } = pausableHarness();
    deps.createOtel = createSandboxAgentOtel as any;
    const incidentRequest: AgentRunRequest = {
      ...engineReq,
      permissions: { default: "ask" },
      customTools: [
        { name: "tool-a", permission: "ask" },
        { name: "tool-b", permission: "ask" },
      ],
      messages: [{ role: "user", content: "run both writes in parallel" }],
    };
    const acquired = await acquireEnvironment(incidentRequest, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, incidentRequest, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tool-a",
        title: "tool-a",
        rawInput: { target: "a" },
      }),
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tool-b",
        title: "tool-b",
        rawInput: { target: "b" },
      }),
    );
    captured.onPermissionRequest!({
      id: "permission-a",
      availableReplies: ["once", "reject"],
      toolCall: {
        toolCallId: "tool-a",
        name: "tool-a",
        rawInput: { target: "a" },
      },
    });
    for (let i = 0; i < 5 && !env.currentTurn?.pause.active; i += 1) {
      await Promise.resolve();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-b",
        status: "completed",
        content: "tool-b cancellation closure",
      }),
    );
    const firstResult = await firstTurn;

    assert.equal(firstResult.ok, true);
    assert.equal(firstResult.stopReason, "paused");
    assert.equal(env.parkedApprovals.size, 1);
    assert.deepEqual([...env.parkedApprovals.keys()], ["tool-a"]);
    const gateA = env.parkedApprovals.get("tool-a")!;
    const firstEvents = firstResult.events ?? [];
    assert.equal(
      firstEvents.filter(
        (event) =>
          event.type === "interaction_request" &&
          (event.payload as { toolCallId?: string }).toolCallId === "tool-a",
      ).length,
      1,
    );
    assert.deepEqual(
      firstEvents.filter(
        (event) => event.type === "tool_result" && event.id === "tool-b",
      ),
      [
        {
          type: "tool_result",
          id: "tool-b",
          output: TOOL_NOT_EXECUTED_PAUSED,
          isError: true,
        },
      ],
    );
    assert.equal(
      firstEvents.some(
        (event) => event.type === "tool_result" && event.isError === false,
      ),
      false,
      "the never-started first-turn states have no success record",
    );

    env.clearTurn();
    const secondTurn = runTurn(env, incidentRequest, undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: gateA.permissionId,
            reply: "once",
            toolCallId: gateA.toolCallId,
            toolName: gateA.toolName,
            args: gateA.args,
            interactionToken: gateA.interactionToken,
            promptPromise: gateA.promptPromise,
          },
        ],
        carriedForward: [],
      },
    });
    for (
      let i = 0;
      i < 5 &&
      !calls.permissionReplies.some((reply) => reply.id === gateA.permissionId);
      i += 1
    ) {
      await Promise.resolve();
    }
    assert.equal(
      calls.permissionReplies.filter((reply) => reply.id === gateA.permissionId)
        .length,
      1,
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-a",
        status: "in_progress",
      }),
    );
    captured.onPermissionRequest!({
      id: "permission-b",
      availableReplies: ["once", "reject"],
      toolCall: {
        toolCallId: "tool-b",
        name: "tool-b",
        rawInput: { target: "b" },
      },
    });
    for (let i = 0; i < 5 && !env.currentTurn?.pause.active; i += 1) {
      await Promise.resolve();
    }
    assert.equal(env.currentTurn?.pause.active, true);
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-a",
        status: "completed",
        content: "tool-a real output",
      }),
    );
    const secondResult = await secondTurn;

    assert.equal(secondResult.ok, true);
    assert.equal(secondResult.stopReason, "paused");
    assert.equal(env.parkedApprovals.size, 1);
    assert.deepEqual([...env.parkedApprovals.keys()], ["tool-b"]);
    const gateB = env.parkedApprovals.get("tool-b")!;
    const secondEvents = secondResult.events ?? [];
    assert.deepEqual(
      secondEvents.filter(
        (event) => event.type === "tool_result" && event.id === "tool-a",
      ),
      [
        {
          type: "tool_result",
          id: "tool-a",
          output: "tool-a real output",
          isError: false,
        },
      ],
    );
    assert.equal(
      secondEvents.filter(
        (event) =>
          event.type === "interaction_request" &&
          (event.payload as { toolCallId?: string }).toolCallId === "tool-b",
      ).length,
      1,
    );
    assert.deepEqual(
      secondEvents.filter(
        (event) =>
          event.type === "interaction_response" &&
          (event.payload as { toolCallId?: string }).toolCallId === "tool-a",
      ),
      [
        {
          type: "interaction_response",
          id: gateA.interactionToken,
          kind: "user_approval",
          payload: { toolCallId: "tool-a", approved: true },
        },
      ],
    );

    env.clearTurn();
    const thirdTurn = runTurn(env, incidentRequest, undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: gateB.permissionId,
            reply: "once",
            toolCallId: gateB.toolCallId,
            toolName: gateB.toolName,
            args: gateB.args,
            interactionToken: gateB.interactionToken,
            promptPromise: gateB.promptPromise,
          },
        ],
        carriedForward: [],
      },
    });
    for (
      let i = 0;
      i < 5 &&
      !calls.permissionReplies.some((reply) => reply.id === gateB.permissionId);
      i += 1
    ) {
      await Promise.resolve();
    }
    assert.equal(
      calls.permissionReplies.filter((reply) => reply.id === gateB.permissionId)
        .length,
      1,
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-b",
        status: "completed",
        content: "tool-b real output",
      }),
    );
    calls.resolvePrompt!({
      stopReason: "complete",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const thirdResult = await thirdTurn;

    assert.equal(thirdResult.ok, true);
    assert.equal(thirdResult.stopReason, "complete");
    const thirdEvents = thirdResult.events ?? [];
    assert.deepEqual(
      thirdEvents.filter(
        (event) => event.type === "tool_result" && event.id === "tool-b",
      ),
      [
        {
          type: "tool_result",
          id: "tool-b",
          output: "tool-b real output",
          isError: false,
        },
      ],
    );
    assert.deepEqual(
      thirdEvents.filter(
        (event) =>
          event.type === "interaction_response" &&
          (event.payload as { toolCallId?: string }).toolCallId === "tool-b",
      ),
      [
        {
          type: "interaction_response",
          id: gateB.interactionToken,
          kind: "user_approval",
          payload: { toolCallId: "tool-b", approved: true },
        },
      ],
    );

    const allEvents = [...firstEvents, ...secondEvents, ...thirdEvents];
    const realResults = allEvents.filter(
      (event): event is Extract<AgentEvent, { type: "tool_result" }> =>
        event.type === "tool_result" && event.isError === false,
    );
    assert.deepEqual(
      realResults.map((event) => event.id).sort(),
      ["tool-a", "tool-b"],
      "each call records exactly one real result",
    );
    assert.equal(
      allEvents.some(
        (event) =>
          event.type === "tool_result" &&
          event.id === "tool-a" &&
          (event.output === TOOL_NOT_EXECUTED_PAUSED ||
            event.output === APPROVED_EXECUTION_RESULT_UNKNOWN),
      ),
      false,
      "the approved tool-a result is never replaced by a sentinel",
    );
    assert.equal(
      allEvents.some(
        (event) =>
          event.type === "tool_result" &&
          event.output === "tool-b cancellation closure",
      ),
      false,
      "the cancellation closure is never recorded as success",
    );
    const permissionReplyCounts = new Map<string, number>();
    for (const reply of calls.permissionReplies) {
      permissionReplyCounts.set(
        reply.id,
        (permissionReplyCounts.get(reply.id) ?? 0) + 1,
      );
    }
    assert.deepEqual(
      permissionReplyCounts,
      new Map([
        [gateA.permissionId, 1],
        [gateB.permissionId, 1],
      ]),
    );

    await env.destroy();
  });

  it("re-parks a Pi batch without a closure wait and records real results after the final approval", async () => {
    const batch: PiBatchCall[] = [
      {
        permissionId: "permission-a",
        toolCallId: "tool-a",
        toolName: "tool-a",
        args: { target: "a" },
        output: "tool-a real output",
      },
      {
        permissionId: "permission-b",
        toolCallId: "tool-b",
        toolName: "tool-b",
        args: { target: "b" },
        output: "tool-b real output",
      },
    ];
    const { deps } = pausableHarness({ piBatching: batch });
    deps.createOtel = createSandboxAgentOtel as any;
    const closureWaitMs = 314_159;
    deps.resolveRunLimits = () => ({
      totalMs: 1_000_000,
      idleMs: 500_000,
      ttfbMs: 500_000,
      toolCallMs: closureWaitMs,
    });
    deps.createRunLimits = () => ({
      onTrip() {},
      noteToolCallStart() {},
      noteToolCallEnd() {},
      noteProgress() {},
      notePaused() {},
      dispose() {},
    });
    const realSetTimeout = globalThis.setTimeout;
    let closureWaitCount = 0;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      handler: (...args: any[]) => void,
      timeout?: number,
      ...args: any[]
    ) => {
      if (timeout === closureWaitMs) {
        closureWaitCount += 1;
        return realSetTimeout(handler, 0, ...args);
      }
      return realSetTimeout(handler, timeout, ...args);
    }) as typeof setTimeout);
    let env: SessionEnvironment | undefined;

    try {
      const piRequest: AgentRunRequest = {
        ...engineReq,
        harness: "pi_agenta",
        permissions: { default: "ask" },
        customTools: batch.map((call) => ({
          name: call.toolName,
          permission: "ask",
        })),
        messages: [{ role: "user", content: "run both writes in parallel" }],
      };
      const acquired = await acquireEnvironment(piRequest, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      env = acquired.env;

      const firstResult = await runTurn(env, piRequest, undefined, undefined, {
        approvalParkMode: true,
      });
      assert.equal(firstResult.stopReason, "paused");
      const gateA = env.parkedApprovals.get("tool-a")!;

      env.clearTurn();
      const secondResult = await runTurn(env, piRequest, undefined, undefined, {
        approvalParkMode: true,
        resume: {
          decisions: [
            {
              permissionId: gateA.permissionId,
              reply: "once",
              toolCallId: gateA.toolCallId,
              toolName: gateA.toolName,
              args: gateA.args,
              interactionToken: gateA.interactionToken,
              promptPromise: gateA.promptPromise,
            },
          ],
          carriedForward: [],
        },
      });
      assert.equal(secondResult.stopReason, "paused");
      assert.equal(
        closureWaitCount,
        0,
        "the pending Pi sibling must bypass the bounded closure wait",
      );
      assert.deepEqual(
        (secondResult.events ?? []).filter(
          (event) => event.type === "tool_result",
        ),
        [
          {
            type: "tool_result",
            id: "tool-a",
            output: APPROVED_EXECUTION_RESULT_UNKNOWN,
            isError: true,
          },
        ],
      );
      assert.deepEqual(
        [...(env.parkedApprovedExecutions?.keys() ?? [])],
        ["tool-a"],
      );
      const gateB = env.parkedApprovals.get("tool-b")!;

      env.clearTurn();
      const thirdResult = await runTurn(env, piRequest, undefined, undefined, {
        approvalParkMode: true,
        resume: {
          decisions: [
            {
              permissionId: gateB.permissionId,
              reply: "once",
              toolCallId: gateB.toolCallId,
              toolName: gateB.toolName,
              args: gateB.args,
              interactionToken: gateB.interactionToken,
              promptPromise: gateB.promptPromise,
            },
          ],
          carriedForward: [],
        },
      });
      assert.equal(thirdResult.stopReason, "complete");

      const eventLog = [
        ...(firstResult.events ?? []),
        ...(secondResult.events ?? []),
        ...(thirdResult.events ?? []),
      ];
      const realResults = eventLog.filter(
        (event): event is Extract<AgentEvent, { type: "tool_result" }> =>
          event.type === "tool_result" &&
          (event.output === "tool-a real output" ||
            event.output === "tool-b real output"),
      );
      assert.deepEqual(
        realResults.map((event) => event.id).sort(),
        ["tool-a", "tool-b"],
        "both batched calls record one real result",
      );
      const lastResultByCall = new Map<
        string,
        Extract<AgentEvent, { type: "tool_result" }>
      >();
      for (const event of eventLog) {
        if (event.type === "tool_result" && event.id) {
          lastResultByCall.set(event.id, event);
        }
      }
      assert.equal(
        lastResultByCall.get("tool-a")?.output,
        "tool-a real output",
      );
      assert.equal(lastResultByCall.get("tool-a")?.isError, false);
      assert.equal(
        lastResultByCall.get("tool-b")?.output,
        "tool-b real output",
      );
      assert.equal(lastResultByCall.get("tool-b")?.isError, false);
      assert.equal(env.parkedApprovedExecutions?.size, 0);
    } finally {
      timeoutSpy.mockRestore();
      if (env) await env.destroy();
    }
  });

  it("parks a FIRST-turn Pi batch whose allowed sibling can never close", async () => {
    // The browser pass of 2026-09-04, sessions d66e2920 (17:32Z) and 6d06f624 (17:57Z). The model
    // asked for a Read and a Bash in ONE parallel batch. The Read answered `allow`; the Bash
    // parked. Pi will not execute any call in a batch while a sibling gate is open, so the
    // allowed Read never closed. This is the FIRST turn, and the carry-and-park branch used to
    // require a resume, so the turn took the closure wait instead and sat on the 30-minute
    // per-tool-call bound. It never parked, never emitted `done`, and its alive watchdog kept
    // beating `running=true`, so every durable continuation aimed at the next turn was refused
    // with "Continuation could not establish alive ownership".
    //
    // A healthy gated turn from the same hour shows the Read's `tool_result` BEFORE the Bash
    // gate. Sequential calls leave nothing open at pause time, which is why this only bites a
    // parallel batch.
    const batch: PiBatchCall[] = [
      {
        permissionId: "permission-read",
        toolCallId: "tool-read",
        toolName: "reader",
        args: { path: "notes.md" },
        output: "read output",
      },
      {
        permissionId: "permission-bash",
        toolCallId: "tool-bash",
        toolName: "runner",
        args: { command: "echo one" },
        output: "bash output",
      },
    ];
    const { deps } = pausableHarness({ piBatching: batch });
    deps.createOtel = createSandboxAgentOtel as any;
    // The real responder, so the plan below actually decides. The fake one pends every gate and
    // would never mark an allowed execution, which is the whole precondition here.
    delete (deps as { responderFactory?: unknown }).responderFactory;
    const closureWaitMs = 271_828;
    deps.resolveRunLimits = () => ({
      totalMs: 1_000_000,
      idleMs: 500_000,
      ttfbMs: 500_000,
      toolCallMs: closureWaitMs,
    });
    deps.createRunLimits = () => ({
      onTrip() {},
      noteToolCallStart() {},
      noteToolCallEnd() {},
      noteProgress() {},
      notePaused() {},
      dispose() {},
    });
    // Count the closure waits by their bound, and let one that IS armed fire at once, so the red
    // is an assertion rather than a 30-minute hang.
    const realSetTimeout = globalThis.setTimeout;
    let closureWaitCount = 0;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      handler: (...args: any[]) => void,
      timeout?: number,
      ...args: any[]
    ) => {
      if (timeout === closureWaitMs) {
        closureWaitCount += 1;
        return realSetTimeout(handler, 0, ...args);
      }
      return realSetTimeout(handler, timeout, ...args);
    }) as typeof setTimeout);
    let env: SessionEnvironment | undefined;

    try {
      const piRequest: AgentRunRequest = {
        ...engineReq,
        harness: "pi_agenta",
        permissions: { default: "ask" },
        customTools: [
          { name: "reader", permission: "allow" },
          { name: "runner", permission: "ask" },
        ],
        messages: [{ role: "user", content: "read the file then echo" }],
      };
      const acquired = await acquireEnvironment(piRequest, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      env = acquired.env;

      const result = await runTurn(env, piRequest, undefined, undefined, {
        approvalParkMode: true,
      });

      assert.equal(
        result.stopReason,
        "paused",
        "the gated first turn must END as paused, not hang in terminalization",
      );
      assert.equal(
        closureWaitCount,
        0,
        "an allowed sibling of a pending Pi gate can never close, so the turn must not wait",
      );
      assert.deepEqual(
        [...(env.parkedApprovedExecutions?.keys() ?? [])],
        ["tool-read"],
        "the allowed call is carried so the resume re-announces it",
      );
      assert.ok(
        env.parkedApprovals.has("tool-bash"),
        "the gated call is parked for the human to answer",
      );
    } finally {
      timeoutSpy.mockRestore();
      if (env) await env.destroy();
    }
  });

  it("records the non-retry sentinel when an approved result misses the bound", async () => {
    const { calls, deps, captured } = pausableHarness();
    deps.resolveRunLimits = () => ({
      totalMs: 1_000,
      idleMs: 500,
      ttfbMs: 500,
      toolCallMs: 5,
    });
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const firstTurn = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-approved",
        title: "commit",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-approved",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-approved", name: "commit" },
    });
    await firstTurn;

    const held = env.parkedApproval!.promptPromise!;
    env.clearTurn();
    const resumeTurn = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-approved",
            reply: "once",
            toolCallId: "tc-approved",
            toolName: "commit",
            args: {},
            interactionToken: "tc-approved",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate-2",
        title: "deploy",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate-2", name: "deploy" },
    });
    const result = await resumeTurn;

    assert.equal(result.ok, true);
    assert.deepEqual(
      calls.runs[1].settled.filter((entry) => entry.id === "tc-approved"),
      [
        {
          id: "tc-approved",
          message: APPROVED_EXECUTION_RESULT_UNKNOWN,
        },
      ],
    );
    assert.equal(
      APPROVED_EXECUTION_RESULT_UNKNOWN.startsWith(
        DEFERRED_NOT_EXECUTED_PREFIX,
      ),
      false,
    );

    await env.destroy();
  });

  it("parks and resumes a Codex ACP exec gate through respondPermission", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(codexEngineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const p1 = runTurn(env, codexEngineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "exec-codex",
        title: "pnpm test",
        kind: "execute",
        rawInput: { command: "pnpm test", cwd: "/workspace" },
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-codex",
      availableReplies: ["once", "always", "reject"],
      toolCall: {
        kind: "execute",
        rawInput: { command: "pnpm test", cwd: "/workspace" },
        status: "pending",
        toolCallId: "exec-codex",
      },
    });
    await flush();
    const r1 = await p1;

    assert.equal(r1.stopReason, "paused");
    assert.equal(env.parkedApproval?.gateType, "codex-acp-permission");
    assert.equal(env.parkedApproval?.toolName, "pnpm test");
    assert.deepEqual(env.parkedApproval?.args, {
      command: "pnpm test",
      cwd: "/workspace",
    });

    env.clearTurn();
    const held = env.parkedApproval!.promptPromise!;
    const p2 = runTurn(
      env,
      approveResume(true, { harness: "codex", harnessMode: "agent" }),
      undefined,
      undefined,
      {
        approvalParkMode: true,
        resume: {
          decisions: [
            {
              permissionId: "perm-codex",
              reply: "once",
              toolCallId: "exec-codex",
              toolName: "pnpm test",
              args: { command: "pnpm test", cwd: "/workspace" },
              interactionToken: "perm-codex",
              promptPromise: held,
            },
          ],
          carriedForward: [],
        },
      },
    );
    await flush();
    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-codex", reply: "once" },
    ]);

    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "exec-codex",
        status: "completed",
        content: "passed",
      }),
    );
    calls.resolvePrompt!({
      stopReason: "complete",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const r2 = await p2;

    assert.equal(r2.ok, true);
    assert.equal(r2.stopReason, "complete");
    assert.equal(calls.promptCount, 1);

    await env.destroy();
  });

  it("forwards a reject on the resume when the decision is deny", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const p1 = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate", name: "commit", rawInput: {} },
    });
    await flush();
    await p1;

    env.clearTurn();
    const held = env.parkedApproval!.promptPromise!;
    const p2 = runTurn(env, approveResume(false), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-1",
            reply: "reject",
            toolCallId: "tc-gate",
            toolName: "commit",
            args: {},
            interactionToken: "tc-gate",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    calls.resolvePrompt!({ stopReason: "complete" });
    await p2;

    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-1", reply: "reject" },
    ]);
    assert.deepEqual(
      calls.runs[1].emitted.filter(
        (event) => event.type === "interaction_response",
      ),
      [
        {
          type: "interaction_response",
          id: "tc-gate",
          kind: "user_approval",
          payload: { toolCallId: "tc-gate", approved: false },
        },
      ],
    );
    await env.destroy();
  });

  it("a client-tool MCP pause is NOT parkable and tears down cold, even in park mode", async () => {
    const { calls, deps, captured } = pausableHarness({ clientTool: true });
    // The client spec is resolved by NAME from the run's customTools (the run plan, built here)
    // — a real ACP tool-call never carries the spec inline.
    const clientReq: AgentRunRequest = {
      ...engineReq,
      customTools: [{ name: "browser", kind: "client" }],
    };
    const acquired = await acquireEnvironment(clientReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const p1 = runTurn(env, clientReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    // A client-executor gate (spec.kind === "client") routes through pauseClientTool, which never
    // fires onUserApprovalGate, so no parkedApproval is recorded and the pause tears down as today.
    captured.onPermissionRequest!({
      id: "perm-c",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-client", name: "browser" },
    });
    await flush();
    const r1 = await p1;

    assert.equal(r1.stopReason, "paused");
    assert.equal(
      env.parkedApproval,
      undefined,
      "a client-tool pause is not parkable",
    );
    assert.equal(
      calls.sessionDestroyed,
      1,
      "the non-parkable pause destroyed the session, exactly as today",
    );

    await env.destroy();
  });

  it("the F-024 sibling settle runs on a PARKABLE pause: the sibling settles, the gated call stays open", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const p1 = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    // An announced-but-UNGATED sibling tool call (it never raises a permission request, so it gets
    // no card): it can never execute once the turn pauses on the gate, so it must be settled with
    // the deterministic paused result, park or no park.
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-sib",
        title: "read",
        rawInput: { path: "a" },
      }),
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate",
        title: "commit",
        rawInput: { message: "hi" },
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: {
        toolCallId: "tc-gate",
        name: "commit",
        rawInput: { message: "hi" },
      },
    });
    await flush();
    const r1 = await p1;

    assert.equal(r1.stopReason, "paused");
    assert.ok(env.parkedApproval, "the gate parked (park path)");
    const run1 = calls.runs[0];
    assert.deepEqual(
      run1.settled,
      [{ id: "tc-sib", message: TOOL_NOT_EXECUTED_PAUSED }],
      "the orphaned sibling was settled with TOOL_NOT_EXECUTED_PAUSED despite the park",
    );
    assert.ok(
      run1.open.has("tc-gate"),
      "the gated (paused) call itself stays OPEN for the live resume",
    );
    assert.equal(calls.sessionDestroyed, 0, "the park kept the session alive");

    await env.destroy();
  });

  it("two parallel gates each emit a card and BOTH park (neither is force-settled)", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const p1 = runTurn(env, engineReq, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    // Two parallel gated tool calls in one turn. With no latch, each raises its own permission
    // request, emits its own card, and is marked paused — so NEITHER is force-settled, and BOTH
    // are recorded in parkedApprovals for the live resume.
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-g1",
        title: "commit",
      }),
    );
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-g2",
        title: "deploy",
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-g1", name: "commit", rawInput: {} },
    });
    captured.onPermissionRequest!({
      id: "perm-2",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-g2", name: "deploy", rawInput: {} },
    });
    await flush();
    const r1 = await p1;

    assert.equal(r1.stopReason, "paused");
    assert.equal(env.approvalGateCount, 2, "both pending gates were counted");
    assert.equal(env.parkedApprovals.size, 2, "both gates were parked");
    assert.deepEqual(
      [...env.parkedApprovals.keys()].sort(),
      ["tc-g1", "tc-g2"],
      "each gate is keyed by its own tool-call id",
    );
    assert.equal(
      env.nonParkablePauseCount,
      0,
      "no non-parkable pause -> the dispatch parks the whole set",
    );
    const run1 = calls.runs[0];
    assert.deepEqual(
      run1.settled,
      [],
      "neither gate is force-settled: both got a card and are held for the resume",
    );
    assert.ok(run1.open.has("tc-g1"), "the first gate's call stays open");
    assert.ok(run1.open.has("tc-g2"), "the second gate's call stays open");
    assert.equal(
      calls.sessionDestroyed,
      0,
      "the multi-gate park keeps the session alive",
    );

    await env.destroy();
  });
});

/**
 * B18: a turn that pauses for an approval must report each model call's usage exactly once.
 *
 * - A pure warm resume continues the SAME prompt, so its PromptResponse covers the work before
 *   the pause too. The paused turn reports no tokens; the resume reports them all. Pi traces that
 *   prompt under the paused turn's trace, so a Pi resume reports none.
 * - A decision followed by fresh user text finishes the parked prompt and then sends a SECOND
 *   prompt. Each prompt reports only its own work, so a runner-traced turn (Claude, Codex) reports
 *   the sum. The runner used to keep only the second prompt's usage and lose the first. Pi traces
 *   the parked prompt under the paused turn's trace, so its usage stays there.
 * - A cold pause destroys a Pi session. Pi publishes the pre-pause usage as it stops; the paused
 *   turn drains it instead of racing that write.
 */
describe("runTurn: usage across an approval pause", () => {
  function uniqueCwdDeps(deps: SandboxAgentDeps): string {
    const cwd = mkdtempSync(join(tmpdir(), "agenta-pause-usage-"));
    deps.createLocalCwd = () => cwd;
    return join(tmpdir(), "agenta", "telemetry", basename(cwd));
  }

  async function pauseOnGate(
    env: SessionEnvironment,
    captured: ReturnType<typeof pausableHarness>["captured"],
    request: AgentRunRequest,
    approvalParkMode = true,
  ): Promise<AgentRunResult> {
    const turn = runTurn(env, request, undefined, undefined, {
      approvalParkMode,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate",
        title: "commit",
        rawInput: {},
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: { toolCallId: "tc-gate", name: "commit", rawInput: {} },
    });
    await flush();
    return turn;
  }

  function decisionThenPrompt(
    env: SessionEnvironment,
    request: AgentRunRequest,
  ): Promise<AgentRunResult> {
    const parked = env.parkedApproval!;
    env.clearTurn();
    return runTurn(
      env,
      { ...request, messages: [{ role: "user", content: "and now this" }] },
      undefined,
      undefined,
      {
        approvalParkMode: true,
        continuation: true,
        settleApprovalsThenPrompt: {
          decisions: [
            {
              permissionId: parked.permissionId,
              reply: "reject",
              toolCallId: parked.toolCallId,
              toolName: parked.toolName,
              args: parked.args,
              interactionToken: parked.interactionToken,
              promptPromise: parked.promptPromise,
            },
          ],
        },
      },
    );
  }

  async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !check(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(check(), "the awaited condition never became true");
  }

  it("Claude warm resume: the paused turn reports no tokens, the resume reports the whole prompt once", async () => {
    const { calls, deps, captured } = pausableHarness();
    const acquired = await acquireEnvironment(engineReq, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const paused = await pauseOnGate(env, captured, engineReq);
    assert.equal(paused.stopReason, "paused");
    assert.equal(paused.usage?.total ?? 0, 0);
    assert.equal(calls.runs[0].tokenDetails.at(-1), undefined);

    const held = env.parkedApproval!.promptPromise!;
    env.clearTurn();
    const resumed = runTurn(env, approveResume(true), undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-1",
            reply: "once",
            toolCallId: "tc-gate",
            toolName: "commit",
            args: {},
            interactionToken: "tc-gate",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    // claude-agent-acp tallies the whole prompt, the calls before the pause included.
    calls.resolvePrompt!({
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 7 },
    });
    const result = await resumed;
    assert.equal(result.stopReason, "end_turn");
    assert.equal(result.usage?.input, 100);
    assert.equal(result.usage?.output, 20);
    assert.deepEqual(calls.runs[1].tokenDetails.at(-1), {
      input: 100,
      output: 20,
      cacheRead: 7,
      cacheWrite: 0,
    });
    await env.destroy();
  });

  it.each([
    ["claude", engineReq],
    ["codex", codexEngineReq],
  ])(
    "%s decision-then-prompt: reports the parked prompt's usage and the new prompt's, once each",
    async (harness, request) => {
      const { calls, deps, captured } = pausableHarness();
      const acquired = await acquireEnvironment(request, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;

      const paused = await pauseOnGate(env, captured, request);
      assert.equal(paused.stopReason, "paused");
      assert.equal(paused.usage?.total ?? 0, 0);
      const resolveParkedPrompt = calls.resolvePrompt!;

      const turn = decisionThenPrompt(env, request);
      await waitFor(() => calls.permissionReplies.length > 0);
      // The parked prompt ends: its usage covers the work before the pause and after the decision.
      resolveParkedPrompt({
        stopReason: "end_turn",
        usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 5 },
        _meta: {
          quota: {
            model_usage: [
              {
                model: "main-model",
                token_count: { inputTokens: 90, outputTokens: 18 },
              },
              {
                model: "small-model",
                token_count: { inputTokens: 10, outputTokens: 2 },
              },
            ],
          },
        },
      });
      await waitFor(() => calls.promptCount === 2);
      calls.resolvePrompt!({
        stopReason: "end_turn",
        usage: { inputTokens: 30, outputTokens: 6 },
        _meta: {
          quota: {
            model_usage: [
              {
                model: "main-model",
                token_count: { inputTokens: 30, outputTokens: 6 },
              },
            ],
          },
        },
      });
      const result = await turn;

      assert.equal(result.stopReason, "end_turn");
      assert.equal(result.usage?.input, 130);
      assert.equal(result.usage?.output, 26);
      assert.equal(result.usage?.total, 156);
      const detail = calls.runs[1].tokenDetails.at(-1);
      if (harness === "claude") {
        // Every model's rows, summed across both prompts.
        assert.deepEqual(detail, {
          input: 130,
          output: 26,
          cacheRead: 0,
          cacheWrite: 0,
        });
      } else {
        // Codex fills model_usage with its last call only, so the summed `usage` row is used.
        assert.deepEqual(detail, {
          input: 130,
          output: 26,
          cacheRead: 5,
          cacheWrite: 0,
        });
      }
      await env.destroy();
    },
  );

  it("Pi decision-then-prompt: reports only the new prompt's usage; the parked prompt's stays on its own trace", async () => {
    const { calls, deps, captured } = pausableHarness();
    const telemetryDir = uniqueCwdDeps(deps);
    const usagePath = join(telemetryDir, ".agenta-usage.json");
    const request: AgentRunRequest = {
      harness: "pi_core",
      messages: [{ role: "user", content: "do X" }],
    };
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const paused = await pauseOnGate(env, captured, request);
    assert.equal(paused.stopReason, "paused");
    assert.equal(paused.usage?.total ?? 0, 0);
    const resolveParkedPrompt = calls.resolvePrompt!;

    const turn = decisionThenPrompt(env, request);
    await waitFor(() => calls.permissionReplies.length > 0);
    // Pi settles the parked prompt under the paused turn's trace, which its spans total.
    writeFileSync(
      usagePath,
      JSON.stringify({ input: 100, output: 20, total: 120, cost: 0.5 }),
    );
    resolveParkedPrompt({ stopReason: "end_turn" });
    await waitFor(() => calls.promptCount === 2);
    // The new prompt's `before_agent_start` cleared the sidecar; its settle writes its own.
    writeFileSync(
      usagePath,
      JSON.stringify({ input: 30, output: 6, total: 36, cost: 0.25 }),
    );
    calls.resolvePrompt!({ stopReason: "end_turn" });
    const result = await turn;

    assert.equal(result.stopReason, "end_turn");
    // Adding the parked prompt's usage here would count it on this turn's root as well.
    assert.deepEqual(result.usage, {
      input: 30,
      output: 6,
      total: 36,
      cost: 0.25,
    });
    await env.destroy();
  });

  it("Pi warm resume: reports no usage; the parked prompt's stays on its own trace", async () => {
    const { calls, deps, captured } = pausableHarness();
    const telemetryDir = uniqueCwdDeps(deps);
    const request: AgentRunRequest = {
      harness: "pi_core",
      messages: [{ role: "user", content: "do X" }],
    };
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;

    const paused = await pauseOnGate(env, captured, request);
    assert.equal(paused.stopReason, "paused");
    assert.equal(paused.usage?.total ?? 0, 0);

    const held = env.parkedApproval!.promptPromise!;
    env.clearTurn();
    const resumed = runTurn(env, request, undefined, undefined, {
      approvalParkMode: true,
      resume: {
        decisions: [
          {
            permissionId: "perm-1",
            reply: "once",
            toolCallId: "tc-gate",
            toolName: "commit",
            args: {},
            interactionToken: "tc-gate",
            promptPromise: held,
          },
        ],
        carriedForward: [],
      },
    });
    await flush();
    // Pi settles the parked prompt under the paused turn's trace, which its spans total.
    writeFileSync(
      join(telemetryDir, ".agenta-usage.json"),
      JSON.stringify({ input: 100, output: 20, total: 120, cost: 0.5 }),
    );
    calls.resolvePrompt!({ stopReason: "end_turn" });
    const result = await resumed;

    assert.equal(result.stopReason, "end_turn");
    // Reporting it here would count it on this turn's root as well.
    assert.equal(result.usage?.total ?? 0, 0);
    assert.equal(result.usage?.cost ?? 0, 0);
    await env.destroy();
  });

  it("Pi cold pause: drains the pre-pause usage Pi publishes as its session stops", async () => {
    const { deps, captured } = pausableHarness();
    const telemetryDir = uniqueCwdDeps(deps);
    const request: AgentRunRequest = {
      harness: "pi_core",
      messages: [{ role: "user", content: "do X" }],
    };
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;
    // Pi writes its sidecar as the destroyed prompt settles, a moment after the destroy returns.
    const destroySession = env.sandbox.destroySession.bind(env.sandbox);
    env.sandbox.destroySession = async (id: string) => {
      await destroySession(id);
      setTimeout(() => {
        writeFileSync(
          join(telemetryDir, ".agenta-usage.json"),
          JSON.stringify({ input: 40, output: 8, total: 48, cost: 0.2 }),
        );
      }, 20);
    };

    const paused = await pauseOnGate(env, captured, request, false);
    assert.equal(paused.stopReason, "paused");
    assert.deepEqual(paused.usage, {
      input: 40,
      output: 8,
      total: 48,
      cost: 0.2,
    });
    assert.ok(readFileSync(join(telemetryDir, ".agenta-usage.json")));
    await env.destroy();
  });

  it.each([
    ["claude", engineReq],
    ["codex", codexEngineReq],
  ])(
    "%s cold pause: reports the usage the harness answers the cancelled prompt with",
    async (_harness, request) => {
      vi.stubEnv("AGENTA_RUNNER_COLD_PAUSE_USAGE_SETTLE_MS", "5000");
      try {
        const { calls, deps, captured } = pausableHarness();
        const acquired = await acquireEnvironment(request, deps);
        assert.equal(acquired.ok, true);
        if (!acquired.ok) return;
        const env = acquired.env;
        // `destroySession` sends session/cancel. The harness ends the open prompt as cancelled,
        // with the usage of the work before the pause, a moment after the cancel.
        const destroySession = env.sandbox.destroySession.bind(env.sandbox);
        env.sandbox.destroySession = async (id: string) => {
          await destroySession(id);
          setTimeout(() => {
            captured.onEvent!(
              updateEvent({
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "*Conversation interrupted*" },
              }),
            );
            captured.onEvent!(
              updateEvent({
                sessionUpdate: "usage_update",
                used: 900,
                size: 200000,
                cost: { amount: 0.3, currency: "USD" },
              }),
            );
            calls.resolvePrompt!({
              stopReason: "cancelled",
              usage: { inputTokens: 40, outputTokens: 8, cachedReadTokens: 3 },
            });
          }, 20);
        };

        const paused = await pauseOnGate(env, captured, request, false);
        assert.equal(paused.stopReason, "paused");
        assert.equal(calls.sessionDestroyed, 1);
        assert.equal(paused.usage?.input, 40);
        assert.equal(paused.usage?.output, 8);
        assert.deepEqual(calls.runs[0].tokenDetails.at(-1), {
          input: 40,
          output: 8,
          cacheRead: 3,
          cacheWrite: 0,
        });
        // Only the usage update reaches the run; the cancel's text is a teardown artifact.
        const kinds = calls.runs[0].handled.map((u: any) => u?.sessionUpdate);
        assert.ok(kinds.includes("usage_update"));
        assert.ok(!kinds.includes("agent_message_chunk"));
        await env.destroy();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    ["claude", engineReq],
    ["codex", codexEngineReq],
  ])(
    "%s user Stop: reports the usage the harness answers the cancelled prompt with",
    async (_harness, request) => {
      const { calls, deps, captured } = pausableHarness();
      const acquired = await acquireEnvironment(request, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;
      // `cancelSession` sends session/cancel. The harness ends the open prompt as cancelled, with
      // the usage of the work before the Stop.
      env.sandbox.cancelSession = async () => {
        setTimeout(() => {
          captured.onEvent!(
            updateEvent({
              sessionUpdate: "usage_update",
              used: 900,
              size: 200000,
              cost: { amount: 0.3, currency: "USD" },
            }),
          );
          calls.resolvePrompt!({
            stopReason: "cancelled",
            usage: { inputTokens: 50, outputTokens: 9, cachedWriteTokens: 4 },
          });
        }, 20);
      };

      const controller = new AbortController();
      const turn = runTurn(env, request, undefined, controller.signal, {
        approvalParkMode: true,
      });
      await flush();
      controller.abort();
      const result = await turn;

      assert.equal(result.stopReason, "cancelled");
      assert.equal(result.cancelSettled, true);
      assert.equal(result.usage?.input, 50);
      assert.equal(result.usage?.output, 9);
      assert.deepEqual(calls.runs[0].tokenDetails.at(-1), {
        input: 50,
        output: 9,
        cacheRead: 0,
        cacheWrite: 4,
      });
      await env.destroy();
    },
  );
});

describe("runTurn: a Claude cost reading that lands after the turn's usage", () => {
  it.each([
    ["while the finished turn still owns the session", false],
    ["between turns", true],
  ])(
    "does not change that turn's usage and moves the next turn's baseline (%s)",
    async (_when, clearedFirst) => {
      const { calls, deps, captured } = pausableHarness();
      // The real tracer, so a stream reading reaches the turn's usage.
      deps.createOtel = createSandboxAgentOtel;
      const acquired = await acquireEnvironment(engineReq, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;
      const costReading = (amount: number) =>
        updateEvent({
          sessionUpdate: "usage_update",
          used: 900,
          cost: { amount, currency: "USD" },
        });

      // Turn 1: the prompt response resolves before its SSE usage_update.
      const first = runTurn(env, engineReq);
      await flush();
      calls.resolvePrompt!({
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 5 },
      });
      const firstResult = await first;
      if (clearedFirst) env.clearTurn();
      captured.onEvent!(costReading(0.1));
      assert.equal(firstResult.usage?.cost, undefined);
      assert.equal(env.currentTurn?.run.usage()?.cost, undefined);
      env.clearTurn();

      // Turn 2: its reading arrives in time; it reports only its own share.
      const second = runTurn(env, engineReq);
      await flush();
      captured.onEvent!(costReading(0.15));
      calls.resolvePrompt!({
        stopReason: "end_turn",
        usage: { inputTokens: 20, outputTokens: 6 },
      });
      const secondResult = await second;
      assert.equal(secondResult.usage?.cost, 0.05);
      await env.destroy();
    },
  );
});

/**
 * A pausable harness whose turn log behaves like the api's: a start write on an index the log
 * already holds answers 409.
 */
function pausableHarnessWithTurnLog() {
  const harness = pausableHarness();
  harness.deps.sessionContinuityStore = new SessionContinuityStore();
  harness.deps.hydrateHarnessSessionFromDurable = async () => {};
  const ledger = new Map<number, { endTime?: string }>();
  const startedTurnIndexes: number[] = [];
  const appendSessionTurn: NonNullable<
    SandboxAgentDeps["appendSessionTurn"]
  > = async (sessionId, _harness, turnIndex) => {
    startedTurnIndexes.push(turnIndex);
    if (ledger.has(turnIndex))
      throw new SessionTurnIndexTaken(sessionId, turnIndex);
    ledger.set(turnIndex, {});
    return true;
  };
  appendSessionTurn.complete = async (_sessionId, turnIndex, turn) => {
    const row = ledger.get(turnIndex);
    if (row) row.endTime = turn.endTime;
  };
  harness.deps.appendSessionTurn = appendSessionTurn;
  return { ...harness, ledger, startedTurnIndexes };
}

const turnLogRequest: AgentRunRequest = {
  ...engineReq,
  ...auth,
  sessionId: "sess-stop",
  streamId: "stream-1",
  turnId: "turn-1",
};

describe("runTurn: a Stop on a parked approval spends the paused turn's index", () => {
  it("the next fresh prompt on the same warm environment takes the next index", async () => {
    resetAppliedCommandsForTest();
    const { calls, deps, captured, ledger, startedTurnIndexes } =
      pausableHarnessWithTurnLog();
    const request = turnLogRequest;
    const acquired = await acquireEnvironment(request, deps);
    assert.equal(acquired.ok, true);
    if (!acquired.ok) return;
    const env = acquired.env;
    // The harness answers the cancel by settling the held prompt, as Claude does.
    (
      env.sandbox as { cancelSession?: (id: string) => Promise<void> }
    ).cancelSession = async () => {
      calls.resolvePrompt?.({ stopReason: "cancelled" });
    };

    const paused = runTurn(env, request, undefined, undefined, {
      approvalParkMode: true,
    });
    await flush();
    captured.onEvent!(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "tc-gate",
        title: "Bash",
        rawInput: { command: "ls" },
      }),
    );
    captured.onPermissionRequest!({
      id: "perm-1",
      availableReplies: ["once", "reject"],
      toolCall: {
        toolCallId: "tc-gate",
        name: "Bash",
        rawInput: { command: "ls" },
      },
    });
    await flush();
    assert.equal((await paused).stopReason, "paused");
    assert.deepEqual([...ledger.keys()], [0]);
    env.clearTurn();

    const outcome = await applyCommand(
      {
        id: "cmd-stop-parked",
        projectId: "proj-1",
        sessionId: "sess-stop",
        kind: "cancel",
        target: { turnId: "turn-1", expectedTurnId: null },
        createdAt: new Date().toISOString(),
      },
      {
        findLive: () => undefined,
        isParked: () => ({
          turnId: "turn-1",
          stop: () =>
            stopParkedApprovalSession({
              environment: env,
              repark: async () => true,
              teardown: async () => {
                throw new Error("a settled Stop must not tear down");
              },
              cancelSettleMs: 1_000,
            }),
        }),
        report: async () => {},
      },
    );
    assert.equal(outcome.execution.state, "stopped");
    assert.deepEqual(calls.permissionReplies, [
      { id: "perm-1", reply: "reject" },
    ]);
    // The warm-cache check compares this against the turn log's latest index, which is still 0.
    assert.equal(env.continuityTurnIndex, 0);

    env.clearTurn();
    const fresh = runTurn(
      env,
      {
        ...request,
        turnId: "turn-2",
        messages: [{ role: "user", content: "next" }],
      },
      undefined,
      undefined,
      { approvalParkMode: true, continuation: true },
    );
    await flush();
    calls.resolvePrompt!({
      stopReason: "end_turn",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const result = await fresh;

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(startedTurnIndexes, [0, 1]);
    assert.equal(calls.promptCount, 2);
    assert.ok(
      !calls.logs.some((line) =>
        line.includes("already written by another runner"),
      ),
    );
    await env.destroy();
  });
});

describe("runTurn: an answered parked approval spends its turn's index once", () => {
  it.each([
    ["approved", "once"],
    ["denied", "reject"],
  ] as const)(
    "a fresh prompt after the %s resume takes the next index",
    async (_label, reply) => {
      const { calls, deps, captured, ledger, startedTurnIndexes } =
        pausableHarnessWithTurnLog();
      const acquired = await acquireEnvironment(turnLogRequest, deps);
      assert.equal(acquired.ok, true);
      if (!acquired.ok) return;
      const env = acquired.env;

      const paused = runTurn(env, turnLogRequest, undefined, undefined, {
        approvalParkMode: true,
      });
      await flush();
      captured.onEvent!(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "tc-gate",
          title: "commit",
          rawInput: { message: "hi" },
        }),
      );
      captured.onPermissionRequest!({
        id: "perm-1",
        availableReplies: ["once", "reject"],
        toolCall: {
          toolCallId: "tc-gate",
          name: "commit",
          rawInput: { message: "hi" },
        },
      });
      await flush();
      assert.equal((await paused).stopReason, "paused");

      env.clearTurn();
      const held = env.parkedApproval!.promptPromise!;
      const resumed = runTurn(
        env,
        approveResume(reply === "once", {
          sessionId: "sess-stop",
          streamId: "stream-1",
          turnId: "turn-1",
        }),
        undefined,
        undefined,
        {
          approvalParkMode: true,
          resume: {
            decisions: [
              {
                permissionId: "perm-1",
                reply,
                toolCallId: "tc-gate",
                toolName: "commit",
                args: { message: "hi" },
                interactionToken: "tc-gate",
                promptPromise: held,
              },
            ],
            carriedForward: [],
          },
        },
      );
      await flush();
      calls.resolvePrompt!({
        stopReason: "complete",
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const resumedResult = await resumed;
      assert.equal(resumedResult.ok, true, resumedResult.error);
      assert.deepEqual(calls.permissionReplies, [{ id: "perm-1", reply }]);
      assert.equal(typeof ledger.get(0)?.endTime, "string");

      env.clearTurn();
      const fresh = runTurn(
        env,
        {
          ...turnLogRequest,
          turnId: "turn-2",
          messages: [{ role: "user", content: "next" }],
        },
        undefined,
        undefined,
        { approvalParkMode: true, continuation: true },
      );
      await flush();
      calls.resolvePrompt!({
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const result = await fresh;

      assert.equal(result.ok, true, result.error);
      assert.deepEqual(startedTurnIndexes, [0, 0, 1]);
      assert.ok(
        !calls.logs.some((line) =>
          line.includes("already written by another runner"),
        ),
      );
      await env.destroy();
    },
  );
});
