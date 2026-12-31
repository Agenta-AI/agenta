/**
 * Agent runner HTTP server: the HTTP transport for the Harness port.
 *
 * Same contract as the CLI, exposed over HTTP so the wrapper can run as its own
 * container (a sidecar) that the Python service calls in-network:
 *
 *   GET  /health              -> runner identity ({ status, runner, protocol, engines, harnesses,
 *                             replicaId })
 *   GET  /subscription-status -> one login state per harness (no paths, no credentials)
 *   POST/DELETE /subscription-login/attempts[/{id}] -> device-code login for a hosted
 *                             subscription connection (the login goes to the API, never to a user)
 *   POST /stream              -> body is an AgentRunRequest, NDJSON event stream (alias: POST /run)
 *   POST /kill                -> best-effort, idempotent teardown, scoped to one { sessionId, projectId }
 *   POST /cancel              -> stop the CURRENT TURN of one session and keep it warm
 *
 * Uses Node's built-in http server (no framework dependency).
 *
 * `createAgentServer(run)` is the testable seam: it builds the server around an injectable
 * engine runner so the HTTP behavior can be tested with a fake engine (no live harness).
 */
import { join } from "node:path";
import { apiBase, envApiUrl, runWithRequestApiBase } from "./apiBase.ts";
import {
  signAgentMountCredentials,
  signMountCredentialsBySlug,
  signRunDrive,
} from "./engines/sandbox_agent/run-drives.ts";
import { runWithStallRetry } from "./lifecycle/stall-retry.ts";
import {
  loadTurnApprovalRows,
  TurnApprovalRows,
} from "./sessions/interactions.ts";
import type { PlatformCredentialSource } from "./sessions/auth.ts";
import { withDaytonaActivityHeartbeat } from "./engines/sandbox_agent/daytona-heartbeat.ts";
import {
  isRunnerShutdownAbort,
  isUserStopAbort,
  USER_STOP_ABORT_REASON,
} from "./sessions/stop-signal.ts";
import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import type {
  AgentRunRequest,
  AgentRunResult,
  EmitEvent,
  StreamRecord,
} from "./protocol.ts";
import { currentUserTurn } from "./protocol.ts";
import {
  attachmentCountError,
  claimAttachments,
} from "./sessions/attachments.ts";
import {
  acquireEnvironment,
  destroyInFlightSandboxes,
  destroyInFlightSandboxesForSession,
  resolveKeepaliveMount,
  runSandboxAgent,
  runTurn,
  unpooledTeardownReason,
  type ParkedApproval,
  type SessionEnvironment,
} from "./engines/sandbox_agent.ts";
import type { SandboxAgentDeps } from "./engines/sandbox_agent/runtime-contracts.ts";
import { readLatestSessionTurn } from "./engines/sandbox_agent/session-continuity-durable.ts";
import { sessionContinuityStore } from "./engines/sandbox_agent/session-continuity.ts";
import { withGatewayErrorDetail } from "./engines/sandbox_agent/engine.ts";
import {
  cancelHarnessTurn,
  resolveCancelSettleMs,
} from "./engines/sandbox_agent/cancel-turn.ts";
import {
  isMountAnswering,
  type MountCredentials,
} from "./engines/sandbox_agent/mount.ts";
import type { TeardownReason } from "./engines/sandbox_agent/teardown.ts";
import {
  approvalDecisionForToolCall,
  poolKeyFor,
  projectScopeFor,
  readKeepaliveConfig,
  tailIsFreshUserMessage,
  type KeepaliveConfig,
  type KeepaliveProviderName,
} from "./engines/sandbox_agent/session-identity.ts";
import {
  platformCredentialForRequest,
  runCredential,
} from "./engines/sandbox_agent/runtime-policy.ts";
import { endpointHost } from "./tracing/export-diagnostics.ts";
import { publicApiBaseConfigured } from "./tracing/otel.ts";
import { SessionPool } from "./engines/sandbox_agent/session-pool.ts";
import { runnerInfo } from "./version.ts";
import { subscriptionStatusResponse } from "./subscription-status.ts";
import {
  abandonSubscriptionLogins,
  subscriptionLoginAttempts,
  SUBSCRIPTION_LOGIN_PROVIDER,
} from "./subscription-login-attempts.ts";
import {
  assertProvidersSandboxed,
  assertRunnerToken,
  loadRunnerConfig,
  replaceRunnerConfig,
  sandboxProviderTraits,
  runnerConfigSummary,
} from "./config/runner-config.ts";
import { seedPinnedAgentProcesses } from "./engines/sandbox_agent/adapter-seed.ts";
import { rootRunnerProblem } from "./engines/sandbox_agent/session-mount-namespace.ts";
import { flushPendingDaytonaSecretCleanups } from "./engines/sandbox_agent/daytona-secret-provider.ts";
import { isEntrypoint } from "./entry.ts";
import { insecureEgressAllowed } from "./tools/ssrf-guard.ts";
import {
  admissionRefusal,
  SESSION_TURN_IN_USE_CODE,
} from "./sessions/admission.ts";
import { claimTurnInFlight } from "./sessions/turn-inflight.ts";
import {
  ACCESS_DENIED_ABORT_REASON,
  ACCESS_DENIED_CODE,
  ACCESS_DENIED_MESSAGE,
  accessDenied,
  accessDeniedDetail,
  watchAccessDenied,
} from "./sessions/access-denied.ts";
import {
  REPLICA_ADDRESS,
  REPLICA_ID,
  startAliveWatchdog,
} from "./sessions/alive.ts";
import {
  applyCommand,
  holdsSession,
  reportContinuationAdmission,
  type ControlCommand,
  type ParkedSessionControl,
} from "./sessions/control-channel.ts";
import { claimContinuationAdmission } from "./sessions/continuation-admission.ts";
import {
  findExecution,
  liveExecutions,
  noteExecutionProject,
  registerExecution,
  unregisterExecution,
} from "./sessions/execution-registry.ts";
import {
  beginDrain,
  cancelExecutions,
  cancelParkedPrompts,
  drainThenTearDown,
  withinBudget,
  isDraining,
  shutdownCancelBudgetMs,
} from "./lifecycle/shutdown.ts";
import {
  awaitTurnOrAbandon,
  resolveTurnSettleLimits,
} from "./sessions/turn-settle.ts";
import {
  ABANDONED_TURN_MARKER,
  RUNNER_RESTARTING_MESSAGE,
  RUNNER_SHUTDOWN_REASON,
  abandonedTurnMessage,
  type RunErrorCode,
} from "./engines/sandbox_agent/errors.ts";
import {
  buildWorkflowReferenceList,
  cancelStaleInteractions,
} from "./sessions/interactions.ts";
import { proposeSessionName } from "./sessions/name.ts";
import {
  buildPersistingEmitter,
  reportPendingRecordsIncomplete,
  reportRecordsIncomplete,
  takePersistFailures,
} from "./sessions/persist.ts";
import { seedForRun } from "./redaction.ts";
import type { InProcessProvider } from "./engines/inprocess/index.ts";
import { endActiveTurns, registerActiveTurn } from "./sessions/active-turns.ts";
import { DAYTONA_DURABLE_MOUNT_ROOT, resolveSandboxProviderId, runnerStateDir } from "./engines/sandbox_agent/run-plan.ts";
import { applySandboxRouting } from "./engines/sandbox_agent/sandbox-routing.ts";
import { routeGatewayInNetwork } from "./engines/sandbox_agent/gateway-in-network.ts";
import { startSubscriptionHomeSweeper } from "./engines/sandbox_agent/subscription-login/retention.ts";
import {
  KILL_DEADLINE_MS,
  killSessionSandboxesByLabel,
  whenAborted,
  type KillSessionSandboxes,
} from "./engines/sandbox_agent/kill-by-label.ts";
import { endAbandonedTurn, noteTurnScope, runOnSandboxProvider } from "./metering/turn-admission.ts";

/** How long a shutdown waits for interrupted turns to write their terminal records. */
const SHUTDOWN_TURN_END_BUDGET_MS = 10_000;
/**
 * The bound on each shutdown delete sweep: the keep-alive pools, the in-flight runs, then the
 * stopped sandboxes whose Secret cleanup still waits on a timer.
 */
const SHUTDOWN_DELETE_BUDGET_MS = 10_000;
/** The bound on the wait for in-process command sandboxes still being deleted in the background. */
const SHUTDOWN_INPROCESS_SETTLE_MS = 20_000;
/** How long an in-process run gets to unwind after its abort, inside the shutdown budget above. */
const INPROCESS_ABANDON_GRACE_MS = 3_000;

function inRunnerLimits<L extends { abandonGraceMs: number }>(limits: L, harnessInRunner: boolean): L {
  return harnessInRunner ? { ...limits, abandonGraceMs: Math.min(limits.abandonGraceMs, INPROCESS_ABANDON_GRACE_MS) } : limits;
}

// Server binding (host/port) comes from the typed `RunnerConfig` resolved at boot. The host
// binds to loopback by default (sidecar-trust step 1): the `/run` body carries plaintext provider
// secrets and reusable bearer tokens, so the sidecar MUST sit on a trusted, non-public network.
// In Kubernetes/Compose, set `AGENTA_RUNNER_HOST` to the private pod/internal-network interface;
// never publish the port to the host.

// Required shared `/run` token (sidecar-trust step 2). Every request must present the same secret
// (in `Authorization: Bearer <token>` or `X-Agenta-Runner-Token: <token>`) or it is rejected with
// 401. There is no unauthenticated mode: `assertRunnerToken` refuses to boot the HTTP surface
// without the token, so by the time a request reaches here the secret always exists. Defense-in-depth
// ON TOP OF network isolation, not a replacement; a static shared secret is not a substitute for TLS
// (deferred).
const RUNNER_TOKEN_ENV = "AGENTA_RUNNER_TOKEN";

// Per-box in-flight counter: gates `/stream` and the `/run` back-compat alias at the process,
// independent of the per-project DB count, so one hot replica can't saturate. Value from config.
const CONCURRENCY_LIMIT_ENV = "AGENTA_RUNNER_CONCURRENCY_LIMIT";
const DEFAULT_CONCURRENCY_LIMIT = 1000;

function concurrencyLimit(): number {
  const raw = process.env[CONCURRENCY_LIMIT_ENV];
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_CONCURRENCY_LIMIT;
}

let inFlight = 0;

/**
 * Whether this process still runs an admitted execution. The execution registry holds every
 * session-owned turn, Daytona and in-process alike; the request count adds the runs without a
 * session. A turn parked on an approval has neither, because it runs nothing.
 */
export function hasRunningWork(): boolean {
  return inFlight > 0 || liveExecutions().length > 0;
}

/** Constant-time string compare so the token check does not leak length/prefix via timing. */
function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** The bearer/token a caller presented, from either accepted header. Empty string if none. */
function presentedToken(req: IncomingMessage): string {
  const header = req.headers["x-agenta-runner-token"];
  if (typeof header === "string" && header) return header;
  const auth = req.headers["authorization"];
  // Linear scan, not a regex: `/^Bearer\s+(.+)$/` is polynomial-ReDoS (js/polynomial-redos) —
  // `\s+` and `.+` both match spaces, so a long all-space header backtracks in O(n^2) and stalls
  // the single-threaded runner. The fixed `^Bearer\s` prefix has no ambiguous quantifier (O(n));
  // `slice(6).trim()` then yields the same token `\s+(.+)` did.
  if (typeof auth === "string" && /^Bearer\s/i.test(auth)) {
    const token = auth.slice(6).trim();
    if (token) return token;
  }
  return "";
}

/** Whether this `/run` request is authorized; the presented token must match `AGENTA_RUNNER_TOKEN` exactly. */
function isAuthorized(req: IncomingMessage): boolean {
  const expected = process.env[RUNNER_TOKEN_ENV];
  // Fail closed. `loadRunnerConfig` already refused to boot without a token, so a missing value
  // here means the environment was mutated out from under a running process — deny, never accept.
  if (!expected) return false;
  return tokensMatch(presentedToken(req), expected);
}

/**
 * Per-run flags the HTTP edge passes alongside the request. `clientGone` reports whether the
 * streaming client has disconnected: session-owned runs survive disconnect (the run `signal` is
 * deliberately NOT aborted), so the keep-alive park decision needs this separate channel to obey
 * "disconnect means destroy, never park".
 */
export interface RunAgentOptions {
  clientGone?: () => boolean;
  /** The alive watchdog's credential lease; it refreshes the value during long turns. */
  credentialLease?: PlatformCredentialSource;
  /** The session's answered approval rows, read once at turn start (see `TurnApprovalRows`). */
  approvalRows?: TurnApprovalRows;
}

/** Run one request through an engine. Tests inject a fake to avoid a live harness. */
export type RunAgent = (
  request: AgentRunRequest,
  emit?: EmitEvent,
  signal?: AbortSignal,
  options?: RunAgentOptions,
) => Promise<AgentRunResult>;

/**
 * Whether this request is session-owned (a run the runner coordinates + persists).
 * A `sessionId` is sufficient — it names the conversation. The SDK sends a `turnId` on every
 * session run, but the runner mints one when it is absent, so it is NOT part of the gate.
 */
function isSessionOwned(request: AgentRunRequest): boolean {
  return !!request.sessionId?.trim();
}

/**
 * The turn correlator: identifies the currently-running stream. The client's `turnId` wins;
 * the runner mints one only when the request has none. A turn_id is a lock value, not a pk.
 */
function resolveTurnId(request: AgentRunRequest): string {
  return request.turnId?.trim() || randomUUID();
}

function apiBaseFromRequest(request: AgentRunRequest): string | undefined {
  const endpoint = request.telemetry?.exporters?.otlp?.endpoint?.trim();
  if (!endpoint) return undefined;
  const marker = "/otlp/";
  const idx = endpoint.indexOf(marker);
  if (idx === -1) return undefined;
  return endpoint.slice(0, idx).replace(/\/+$/, "");
}

// --- Session keep-alive dispatch (flag-gated OFF by default) ---------------- //

/**
 * The session decision logic lives in `lifecycle/session-coordinator.ts` (lifecycle migration,
 * step 3). This file kept what a transport owns: HTTP, authentication, request decoding,
 * concurrency, and the watchdog.
 *
 * The seams are re-exported below so every existing import path and test keeps working
 * unchanged. That is what makes the extraction reviewable: the diff is a move, not a rewrite.
 */
import { AcquireAbortedError } from "./environment/acquire-abort.ts";
import { applyReconcilePlan } from "./environment/apply-plan.ts";
import {
  klog,
  runWithKeepalive,
  resolveKeepaliveDispatch,
  type KeepaliveEngine,
} from "./lifecycle/session-coordinator.ts";

export {
  klog,
  runWithKeepalive,
  resolveKeepaliveProvider,
  resolveKeepaliveDispatch,
  type KeepaliveContext,
  type KeepaliveEngine,
} from "./lifecycle/session-coordinator.ts";

export const makeKeepaliveEngine = (engineDeps: () => SandboxAgentDeps | Promise<SandboxAgentDeps>): KeepaliveEngine => ({
  resolveKeepaliveMount: (request) => resolveKeepaliveMount(request),
  acquireEnvironment: async (request, signal, presignedMount, emit) =>
    acquireEnvironment(request, await engineDeps(), signal, presignedMount, emit),
  // Every coordinator dispatch reaches runTurn through here, so the pre-turn read lives here
  // once rather than at each of its call sites. It must happen BEFORE runTurn: that function
  // may not suspend before its permission responder is attached.
  runTurn: async (env, request, emit, signal, opts) =>
    withDaytonaActivityHeartbeat(env, async () =>
      runTurn(env, request, emit, signal, {
        ...opts,
        // After the spread so a caller-supplied set wins, and short-circuited so we never CLAIM
        // rows the spread would then discard — a claimed row is spent even if it is thrown away.
        // The coordinator always passes the turn's rows; absent means none, as in the coordinator.
        seededDecisions:
          opts?.seededDecisions ??
          (await (opts?.approvalRows ?? TurnApprovalRows.empty()).claimAll()),
      }),
    ),
  // LIFECYCLE MIGRATION, STEP 6. The live-route applier. The coordinator gates on the plan being
  // entirely live-applicable; this performs it and commits applied state only if all of it landed.
  applyReconcilePlan: (env, request, plan) =>
    applyReconcilePlan(env, request, plan, klog),
  onParkedLive: async (env) => {
    if (!env.plan.isDaytona) return;
    await env.sandbox?.sandbox?.refreshActivity?.(env.sandbox.sandboxId);
  },
  // The warm-path mount probe. `mountedCwd` is set only for a LIVE LOCAL mount: Daytona records
  // an expiry with no host path (the mount lives inside the sandbox and dies with it), and a run
  // whose mount failed or was never signed falls back to an ephemeral cwd and sets nothing. In
  // every one of those cases there is no host mountpoint to probe and no claim to falsify, so the
  // answer is "alive" and the reuse proceeds unchanged.
  isMountAlive: async (env) => {
    // A dead drive of an isolated daemon cannot be repaired in place, so it needs a rebuild as the
    // session folder does. The daemon's bind and this mount are one filesystem and die together.
    const drives = env.daemonMountNamespaceIsolated
      ? env.drives.flatMap((drive) => drive.mountedPath ?? [])
      : [];
    const paths = [...(env.mountedCwd ? [env.mountedCwd] : []), ...drives];
    const alive = await Promise.all(paths.map((path) => isMountAnswering(path, klog)));
    return alive.every(Boolean);
  },
  signDrive: (drive, authorization, signal) =>
    signRunDrive(
      drive,
      {
        apiBase: apiBase(),
        authorization,
        log: (message) => klog(`warm re-sign: ${message}`),
        signal,
      },
      { signBySlug: signMountCredentialsBySlug, signAgent: signAgentMountCredentials },
    ),
  readLatestTurnIndex: async (sessionId, authorization) => {
    const read = await readLatestSessionTurn(sessionId, undefined, {
      authorization,
      log: klog,
    });
    return read.ok ? { ok: true, turnIndex: read.turn?.turn_index } : read;
  },
  // Same acquire -> runTurn -> destroy composition as `runSandboxAgent`, with the presigned
  // mount threaded through so an up-front keep-alive sign is never repeated. Unlike
  // `runSandboxAgent`, it always deletes the sandbox (`unpooledTeardownReason`).
  runCold: async (
    request,
    emit,
    signal,
    presignedMount,
    clientGone,
    credentialLease,
    approvalRows,
  ) => {
    const acquired = await acquireEnvironment(
      request,
      await engineDeps(),
      signal,
      presignedMount,
      emit,
    );
    if (!acquired.ok) return { ok: false, error: acquired.error };
    let result: AgentRunResult | undefined;
    try {
      result = await withDaytonaActivityHeartbeat(acquired.env, async () =>
        runTurn(acquired.env, request, emit, signal, {
          loaded: acquired.env.loadedFromContinuity,
          nativeHistoryVerified: acquired.env.nativeHistoryVerified,
          ...(credentialLease ? { credentialLease } : {}),
          seededDecisions: await (
            approvalRows ?? TurnApprovalRows.empty()
          ).claimAll(),
        }),
      );
      return result;
    } finally {
      // Never parks: the coordinator sends a run here only when it cannot pool it.
      await acquired.env.destroy({
        reason: unpooledTeardownReason(result, signal, clientGone),
      });
    }
  },
});

const realKeepaliveEngine = makeKeepaliveEngine(() => ({}));

const INPROCESS = "inprocess";
/**
 * The `inprocess` provider's code is loaded, and its settings read, on its first run, and only
 * when the deployment enables it: a runner without it never loads that code.
 */
let inProcessProvider: Promise<InProcessProvider> | undefined;
export const inProcessDeps = async (): Promise<SandboxAgentDeps> => {
  inProcessProvider ??= (async () => {
    const config = loadRunnerConfig();
    if (!config.providers.enabled.includes(INPROCESS)) {
      throw new Error(
        "The 'inprocess' sandbox provider is not enabled on this agent service. It is enabled with 'daytona'.",
      );
    }
    const { createInProcessProvider } = await import("./engines/inprocess/index.ts");
    const { sweepTranscriptDirs } = await import("./engines/inprocess/workspace/transcript-store.ts");
    // Before this process holds any in-process workspace, so every folder it finds is a previous process's.
    await sweepTranscriptDirs(`${DAYTONA_DURABLE_MOUNT_ROOT}/mounts`, klog).catch((err) =>
      klog(`[inprocess] conversation file sweep failed: ${String(err).slice(0, 160)}`),
    );
    return createInProcessProvider(config, klog);
  })();
  return (await inProcessProvider).deps;
};

// One engine: `sandbox-agent` drives a harness (Pi or Claude) over ACP. The harness is
// selected by `request.harness`, not by an engine selector. `inprocess` runs Pi in this process
// behind the same session contract, so it takes the same keep-alive path with its own deps.
//
// Provider pools stay separate because their caps budget different resources. Every server path
// that walks `keepalivePools` (kill, shutdown, Stop on a parked approval, stale-card cleanup)
// covers every provider by construction.
const keepaliveConfigs: Record<KeepaliveProviderName, KeepaliveConfig> = {
  local: readKeepaliveConfig("local"),
  daytona: readKeepaliveConfig("daytona"),
  inprocess: readKeepaliveConfig("inprocess"),
};
const keepalivePools: Record<
  KeepaliveProviderName,
  SessionPool<SessionEnvironment>
> = {
  local: new SessionPool<SessionEnvironment>(keepaliveConfigs.local),
  daytona: new SessionPool<SessionEnvironment>(keepaliveConfigs.daytona, klog, {
    strictCapacity: true,
  }),
  inprocess: new SessionPool<SessionEnvironment>(keepaliveConfigs.inprocess, klog),
};
const keepaliveEngines: Record<KeepaliveProviderName, KeepaliveEngine> = {
  local: realKeepaliveEngine,
  daytona: realKeepaliveEngine,
  inprocess: makeKeepaliveEngine(inProcessDeps),
};

const runAgent: RunAgent = (request, emit, signal, options) =>
  runOnSandboxProvider(request, () => resolveTurnId(request), emit, () =>
    dispatchRun(request, emit, signal, options),
  );

function logSandboxRouting(message: string): void {
  process.stderr.write(`${message}\n`);
}

const dispatchRun: RunAgent = async (request, emit, signal, options) => {
  // Read once per turn, before the warm or cold choice, and shared by every attempt: a stall
  // retry or a warm-to-cold fallback keeps the answers this turn already claimed.
  const approvalRows =
    options?.approvalRows ??
    (await loadTurnApprovalRows(
      request.sessionId?.trim(),
      platformCredentialForRequest(request),
      klog,
    ));
  const attempt = async (
    emit: EmitEvent | undefined,
  ): Promise<AgentRunResult> => {
    const inProcess = sandboxProviderTraits(resolveSandboxProviderId(request)).harnessInRunner;
    const provider = resolveKeepaliveDispatch(request, keepaliveConfigs);
    if (!provider) {
      return runSandboxAgent(
        request,
        emit,
        signal,
        inProcess ? await inProcessDeps() : {},
        {
          ...(options?.credentialLease ? { credentialLease: options.credentialLease } : {}),
          approvalRows,
        },
      );
    }
    const config = keepaliveConfigs[provider];
    return runWithKeepalive(request, emit, signal, {
      engine: keepaliveEngines[provider],
      pool: keepalivePools[provider],
      config,
      clientGone: options?.clientGone,
      credentialLease: options?.credentialLease,
      approvalRows,
      // The coordinator is the first place that knows this run's project, because the scope can
      // come from the signed mount rather than the request. A control command needs it to tell
      // one tenant's session from another's.
      onScopeResolved: (projectId) => {
        noteTurnScope(projectId);
        const sessionId = request.sessionId?.trim();
        const turnId = request.turnId?.trim();
        if (sessionId && turnId)
          noteExecutionProject(sessionId, turnId, projectId);
      },
    });
  };

  // A turn that stalled before emitting anything is re-prompted once: nothing ran, so nothing can
  // be repeated. Each attempt streams through its own gate, which keeps a retried attempt's
  // `error` and `done` from reaching the caller. See `stall-retry.ts`.
  return runWithStallRetry(attempt, {
    emit,
    signal,
    log: (message) => process.stderr.write(`${message}\n`),
    sessionId: request.sessionId,
    turnId: request.turnId,
  });
};

/**
 * The stale-cancel exemptions for a parked approval set. A partial live resume owns both the
 * answered and carried gates, so any answer spares every parked token; zero answers spare none.
 * Only an answer the session's rows back counts, the same check the warm resume makes.
 */
export function staleInteractionExemptTokens(
  request: AgentRunRequest,
  parked: ReadonlyMap<string, ParkedApproval>,
  rows: TurnApprovalRows,
): string[] | undefined {
  const hasAnswer = [...parked.values()].some(
    (gate) => approvalDecisionForToolCall(request, gate, rows) !== undefined,
  );
  return hasAnswer
    ? [...parked.values()].map((gate) => gate.interactionToken)
    : undefined;
}

/**
 * A live partial resume owns the whole parked set, including unanswered gates it carries into the
 * next pause. Once any parked gate is answered, the stale sweep must spare every parked token; a
 * zero-answer request owns none and receives no exemptions.
 */
function liveResumeExemptTokens(
  request: AgentRunRequest,
  rows: TurnApprovalRows,
): string[] | undefined {
  const sessionId = request.sessionId?.trim();
  if (!sessionId) return undefined;
  const provider = resolveKeepaliveDispatch(request, keepaliveConfigs);
  if (!provider) return undefined;
  const parked =
    keepalivePools[provider].awaitingApproval(sessionId)?.environment
      .parkedApprovals;
  if (!parked || parked.size === 0) return undefined;
  return staleInteractionExemptTokens(request, parked, rows);
}

/**
 * Stream a run as NDJSON: one `{kind:"event"}` line per event the moment it is built, then
 * exactly one terminal `{kind:"result"}` line (success or failure). Selected by the caller
 * with `Accept: application/x-ndjson`; the one-shot `/run` path is left untouched.
 *
 * For session-owned runs (including explicitly detached shared-sender runs):
 *  - the run survives client disconnect (abort is NOT wired to the response close event);
 *  - every event is persisted producer-side via the record ingest endpoint;
 *  - an alive-lock watchdog heartbeats the coordination plane for the run's lifetime.
 */
async function runAndStream(
  _req: IncomingMessage,
  res: ServerResponse,
  request: AgentRunRequest,
  run: RunAgent,
): Promise<void> {
  // A second request for a turn this process is already serving is a duplicate dispatch, not a
  // new turn. The platform admits it (admission is keyed by turn id), and every side effect it
  // has afterwards lands on the LIVE turn, which shares its id: a persisted failure, a turn-end
  // beat that releases the live turn's lock, and a replaced Stop handle. Bounce it here, before
  // any of that. Durable continuations keep their own exactly-once boundary below.
  const sessionId = request.sessionId?.trim();
  const turnId = request.turnId?.trim();
  let releaseTurn: (() => void) | undefined;
  if (sessionId && turnId && request.controlCommandId === undefined) {
    releaseTurn = claimTurnInFlight(sessionId, turnId);
    if (!releaseTurn) {
      refuseDuplicateTurn(res, sessionId, turnId);
      return;
    }
  }
  try {
    // scope the inferred api base to this request (AsyncLocalStorage), not a process
    // global — a second concurrent request with a different base must not be pinned to the first.
    const requestApiBase = apiBaseFromRequest(request);
    if (requestApiBase) {
      return await runWithRequestApiBase(requestApiBase, () =>
        runAndStreamWithApiBaseResolved(res, request, run),
      );
    }
    return await runAndStreamWithApiBaseResolved(res, request, run);
  } finally {
    releaseTurn?.();
  }
}

/**
 * Answer a duplicate of a running turn: the same refusal a busy session gets at admission
 * (`session_turn_in_use`), with no heartbeat, no registry change and nothing persisted, so the
 * live turn is untouched.
 */
function refuseDuplicateTurn(
  res: ServerResponse,
  sessionId: string,
  turnId: string,
): void {
  const refusal = admissionRefusal({ kind: "in_use" });
  process.stderr.write(
    `[sessions] duplicate turn REFUSED session=${sessionId} turn=${turnId}; ` +
      "this runner is already serving that turn. No heartbeat, no persistence.\n",
  );
  res.writeHead(200, {
    "content-type": "application/x-ndjson",
    "cache-control": "no-cache",
    "x-accel-buffering": "no",
    connection: "keep-alive",
  });
  res.write(
    JSON.stringify({
      kind: "event",
      event: { type: "error", message: refusal.message, code: refusal.code },
    }) + "\n",
  );
  res.write(
    JSON.stringify({
      kind: "result",
      result: {
        ok: false,
        error: refusal.message,
        errorDetail: refusal.detail,
        events: [],
      },
    }) + "\n",
  );
  res.end();
}

async function runAndStreamWithApiBaseResolved(
  res: ServerResponse,
  request: AgentRunRequest,
  run: RunAgent,
): Promise<void> {
  res.writeHead(200, {
    "content-type": "application/x-ndjson",
    "cache-control": "no-cache",
    "x-accel-buffering": "no",
    connection: "keep-alive",
  });

  const sessionOwned = isSessionOwned(request);
  const detached = sessionOwned && request.detached === true;
  const sessionId = request.sessionId!;
  const requestedTurnId = request.turnId?.trim();
  const turnId = resolveTurnId(request);
  // Write the resolved id back: every downstream reader of `request.turnId` (the turns-ledger
  // append, interaction rows) must see the SAME execution id the alive-lock and records use.
  request.turnId = turnId;

  const writeRecord = (record: StreamRecord): void => {
    if (res.writableEnded) return;
    // EVERY result leaves through here, whichever engine path produced it. `engine.ts` recovers
    // the gateway envelope on its own one-shot path, but the session path builds its result in
    // `session-coordinator` and never passes through that call — so a pooled run, which is every
    // playground run, used to reach the SDK with `failure_code: agent_run_failed` and the real
    // `model_not_allowed` readable only as prose (OR28). Recovering at the transport boundary is
    // what makes the two paths answer alike. Idempotent: a result that already carries a detail
    // is returned untouched.
    const settled: StreamRecord =
      record.kind === "result"
        ? { kind: "result", result: withGatewayErrorDetail(record.result) }
        : record;
    res.write(JSON.stringify(settled) + "\n");
  };
  const liveEmit: EmitEvent = (event) => writeRecord({ kind: "event", event });
  const turn = currentUserTurn(request);
  const attachmentError = attachmentCountError(turn.attachments.length);
  if (attachmentError) {
    writeRecord({
      kind: "result",
      result: { ok: false, error: attachmentError, events: [] },
    });
    res.end();
    return;
  }

  const rawControlCommandId = request.controlCommandId;
  const controlCommandId =
    typeof rawControlCommandId === "string"
      ? rawControlCommandId.trim()
      : undefined;
  if (
    rawControlCommandId !== undefined &&
    (!controlCommandId || !sessionOwned || !requestedTurnId)
  ) {
    writeRecord({
      kind: "result",
      result: {
        ok: false,
        error: "A continuation command requires explicit sessionId and turnId.",
        events: [],
      },
    });
    res.end();
    return;
  }

  // This is the continuation's exactly-once admission boundary. Everything above it is pure
  // request validation and remains retryable. A duplicate never creates a controller, never
  // replaces the live-execution registry entry, and never calls the engine.
  let continuationAdmission = controlCommandId
    ? claimContinuationAdmission(controlCommandId, turnId)
    : undefined;
  let continuationAlreadyAdmitted = false;
  if (continuationAdmission?.role === "duplicate") {
    const priorGenerationAdmitted = await continuationAdmission.admitted;
    if (!priorGenerationAdmitted) {
      writeRecord({
        kind: "result",
        result: {
          ok: false,
          error:
            "Continuation admission failed before execution started; retry delivery.",
          events: [],
        },
      });
      res.end();
      return;
    }
    try {
      const admitted = await reportContinuationAdmission({
        commandId: controlCommandId!,
        sessionId,
        executionId: turnId,
      });
      if (!admitted) {
        const live = findExecution(
          projectScopeFor(request, undefined)?.id ?? "",
          sessionId,
        );
        if (!live || live.turnId !== turnId) {
          continuationAdmission.forget();
        }
        writeRecord({
          kind: "result",
          result: {
            ok: true,
            output: "",
            stopReason: "control_command_duplicate",
            events: [],
            sessionId,
          },
        });
        res.end();
        return;
      }
      const promoted = continuationAdmission.promote();
      if (!promoted) {
        throw new Error(
          "Continuation admission changed while recovering; retry delivery.",
        );
      }
      continuationAdmission = promoted;
      continuationAlreadyAdmitted = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `[control] duplicate continuation report failed command=${controlCommandId}: ${message}\n`,
      );
      writeRecord({
        kind: "result",
        result: { ok: false, error: message, events: [] },
      });
      res.end();
      return;
    }
  }

  // Diagnostic: surface whether the session-owned persist/alive path is entered and whether the
  // invoke credential arrived. Empty cred => heartbeat/persist would 401. The two empty cases have
  // different fixes, so name them apart: ABSENT means the caller sent no credential, DROPPED means
  // one arrived but did not attribute to this platform (see `platformCredentialForRequest`).
  const credentialState = platformCredentialForRequest(request)
    ? "present"
    : runCredential(request)
      ? "DROPPED(endpoint-not-agenta-ingest)"
      : "ABSENT(caller-sent-none)";
  process.stderr.write(
    `[sessions] stream sessionOwned=${sessionOwned} sessionId=${sessionId ?? "-"} turnId=${turnId ?? "-"} cred=${credentialState}\n`,
  );

  // Session-owned runs survive client disconnect; detached additionally selects shared response.
  // Non-session runs remain request-owned: closing invoke aborts the turn.
  const controller = new AbortController();
  let clientDisconnected = false;
  // Resolves when the platform tells us this turn is no longer current — a Stop, a takeover,
  // or the API's own execution watchdog having declared the turn lost. `awaitTurnOrAbandon`
  // uses it to stop waiting on a run that may never return. See `sessions/turn-settle.ts`.
  let markInterrupted: ((reason: string) => void) | undefined;
  const interrupted = new Promise<string>((resolve) => {
    markInterrupted = resolve;
  });
  let aliveWatchdog:
    | {
        release: () => Promise<void>;
        abandon: () => void;
        credential: () => string;
        credentialLease: PlatformCredentialSource;
        streamId: () => string | undefined;
        firstBeatOwned: boolean;
        admitted: boolean;
        admissionUnconfirmed?: boolean;
        admissionRejectedStatus?: number;
      }
    | undefined;
  if (!sessionOwned && !detached) {
    // Listen on the response, not the request: the request body is already fully read, so
    // its `close` can fire early on a keep-alive connection. `res` `close` fires when the
    // response connection ends — after a normal `res.end()` (harmless: the run is already
    // done) or when the client drops mid-stream (the case we want to cancel).
    res.on("close", () => controller.abort());
  } else if (!controlCommandId && !detached) {
    // Session-owned: the run signal is deliberately NOT aborted (the run must survive the
    // disconnect and finish), but keep-alive's park decision must still see the disconnect —
    // a disconnected client's session is destroyed at turn end, never parked. The flag is
    // only read while the run is in flight, so the close that follows a normal `res.end()`
    // (after the run resolved) can never affect a park decision.
    res.on("close", () => {
      clientDisconnected = true;
    });
  }
  // A durable continuation (an approval answered in the app, a Send Now on a parked card) has no
  // client to lose. The api dispatches it detached and closes this stream on purpose once the
  // first record arrives, so that close always lands mid-turn: reading it as a disconnect
  // destroyed the warm sandbox the answer had just resumed, and the next message started cold.
  // Its lifetime is the session's, like the turn it continues: a Stop still ends it, and the
  // idle TTL still bounds the park. A detached run (`detached: true`) keeps its warm sandbox for
  // the same reason: a server caller closes its stream on purpose after the first record. The
  // web chat also sends `detached` for a shared-response turn, so a closed tab now parks that
  // sandbox for the idle TTL instead of deleting it.

  // The invoke stream's sole positive payload in shared mode: correlation/acceptance. Live text
  // and tools arrive through /sessions/{id}/events and are filtered from invoke client-side.
  //
  // Emitted only from the admission path below, never here: it switches the client to shared
  // delivery, and a turn the runner is about to refuse (bad attachments, a competing turn already
  // holding the session) must not move the client off its local stream first.
  const emitSessionAccepted = () => {
    if (!detached) return;
    liveEmit({
      type: "data",
      name: "session-accepted",
      data: { sessionId, turnId, executionId: turnId },
      transient: true,
    });
  };

  // The Stop handle is registered only AFTER admission succeeds, further down. A contender that
  // the coordination plane refuses must never replace the admitted turn's handle, or a Stop for
  // the live turn reaches the refused one and the live turn keeps running.
  //
  // A run with no project scope is not registered. `poolKeyFor` forms no key for it either, so
  // it can never park, and Stop falls back to the heartbeat path exactly as it did before.

  if (sessionOwned) {
    try {
      // Await ownership before a durable continuation reports `started`. An ordinary run keeps
      // its historical fail-open heartbeat behavior; only a continuation requires the first beat
      // to affirm that this exact turn owns the coordination row.
      aliveWatchdog = await startAliveWatchdog(
        sessionId,
        turnId,
        platformCredentialForRequest(request),
        () => {
          markInterrupted?.(
            "the platform reported this turn is no longer current (stopped, taken over, or " +
              "declared lost)",
          );
          controller.abort(USER_STOP_ABORT_REASON);
        },
        {
          name: proposeSessionName(request),
          references: buildWorkflowReferenceList(request.runContext?.workflow),
        },
      );
      request.streamId = aliveWatchdog.streamId();
    } catch (error) {
      if (continuationAdmission?.role !== "leader") throw error;
      continuationAdmission.release();
      unregisterExecution(sessionId, turnId);
      const message = error instanceof Error ? error.message : String(error);
      writeRecord({
        kind: "result",
        result: { ok: false, error: message, events: [] },
      });
      res.end();
      return;
    }

    if (
      continuationAdmission?.role === "leader" &&
      !aliveWatchdog.firstBeatOwned
    ) {
      continuationAdmission.release();
      aliveWatchdog.abandon();
      unregisterExecution(sessionId, turnId);
      writeRecord({
        kind: "result",
        result: {
          ok: false,
          error:
            "Continuation could not establish alive ownership; retry delivery.",
          events: [],
        },
      });
      res.end();
      return;
    }
  }

  if (continuationAdmission?.role === "leader") {
    try {
      // The API settles the durable command and marks this execution running before the harness
      // can observe the approval. If the callback fails, release the process-local claim and live
      // registry entry: no engine work started, so redelivery is safe.
      const admitted = continuationAlreadyAdmitted
        ? true
        : await reportContinuationAdmission({
            commandId: controlCommandId!,
            sessionId,
            executionId: turnId,
          });
      if (!admitted) {
        continuationAdmission.release();
        aliveWatchdog?.abandon();
        unregisterExecution(sessionId, turnId);
        writeRecord({
          kind: "result",
          result: {
            ok: true,
            output: "",
            stopReason: "control_command_duplicate",
            events: [],
            sessionId,
          },
        });
        res.end();
        return;
      }
      continuationAdmission.admit();
    } catch (error) {
      continuationAdmission.release();
      aliveWatchdog?.abandon();
      unregisterExecution(sessionId, turnId);
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `[control] continuation admission failed command=${controlCommandId}: ${message}\n`,
      );
      writeRecord({
        kind: "result",
        result: { ok: false, error: message, events: [] },
      });
      res.end();
      return;
    }
  }

  // For session-owned runs: wrap the live emitter so every event is also persisted
  // producer-side, independent of whether the client is still connected.
  let emitFn: EmitEvent = liveEmit;
  // Closed once this request has written the turn's terminal outcome. An abandoned run may
  // still unwind minutes later and emit its own `error`/`done` through the same emitter; the
  // turn already has an ending, and a second one would put two endings in one transcript.
  let turnClosed = false;
  const gatedEmit: EmitEvent = (event) => {
    if (turnClosed) return;
    if (event.type === "error" && event.code === ACCESS_DENIED_CODE)
      accessDeniedEventEmitted = true;
    emitFn(event);
  };
  let flushPersist: (() => Promise<void>) | undefined;
  let approvalRows: TurnApprovalRows | undefined;
  let persistError:
    | ((message: string, code?: RunErrorCode) => void)
    | undefined;
  let persistTerminal: ((stopReason?: string) => void) | undefined;
  let terminalRecordEmitted = false;
  // Watches this turn for a 403 on its session calls (`sessions/access-denied.ts`).
  let stopAccessWatch: (() => void) | undefined;
  let accessDeniedEventEmitted = false;

  try {
    if (sessionOwned) {
      // The request's api base (if any) is already scoped for this call via
      // runWithRequestApiBase in the outer runAndStream — apiBase() below sees it.
      // The runner authenticates session calls AS the invoke caller (the run credential),
      // refreshing it for the turn's lifetime — never the admin key. Project scope is
      // resolved server-side from the credential, so no project_id rides the request.
      //
      // onInterrupted (W7.4): a cancel/steer/kill against this session (via
      // `POST /sessions/streams/` or the runner's own `/kill`) drops this turn's alive lock.
      // The next heartbeat surfaces that as `is_current_turn: false`; wiring it to
      // `controller.abort()` is what makes the control-plane signal actually reach this
      // in-flight run — before this, a session-owned run's controller was never aborted.
      // Awaited (WP3) so the first heartbeat's stream_id is ready before the turn starts.
      //
      // The beat also proposes the two things a headless session otherwise never gets: a name
      // (no browser ever renders it, and the browser is the only other title writer) and the
      // run's workflow references (they ride only a fire-and-forget turn append today, so a
      // dropped append leaves a row the UI cannot open). Both are fill-once server-side.
      const watchdog = aliveWatchdog!;
      aliveWatchdog = watchdog;
      // The heartbeat response already carries the session_streams row id — free, no extra
      // round-trip. Thread it onto the request so the engine's turn-append write has it.
      request.streamId = watchdog.streamId();

      // ADMISSION. That first beat asked the platform's atomic `nx` acquire whether this turn may
      // run, and `admitted: false` means a DIFFERENT turn already holds the session. Stop here.
      //
      // Everything below this point has a side effect that a refused turn must not have:
      // `cancelStaleInteractions` would cancel the LIVE turn's unanswered approval gate, the
      // persisting emitter would write this message into the durable transcript, and `run()` would
      // reach the keepalive pool and destroy the live turn's warm environment. That last one is
      // the double-send bug (#6417, #5539, #5538): the arbiter's answer was already correct, the
      // runner simply never read it before acting.
      //
      // The refusal travels as an `error` EVENT with a stable code plus a failed terminal result,
      // which is the path every runner failure already takes to the browser. Nothing is persisted,
      // so the refused message never appears in the session's history — the client keeps the text.
      if (!watchdog.admitted) {
        const refusal = admissionRefusal(
          watchdog.admissionRejectedStatus !== undefined
            ? { kind: "rejected", status: watchdog.admissionRejectedStatus }
            : watchdog.admissionUnconfirmed
              ? { kind: "unconfirmed" }
              : { kind: "in_use" },
        );
        process.stderr.write(
          `[sessions] admission REFUSED session=${sessionId} turn=${turnId}; ` +
            (watchdog.admissionRejectedStatus !== undefined
              ? `the platform rejected the admission beat with HTTP ${watchdog.admissionRejectedStatus}. `
              : watchdog.admissionUnconfirmed
                ? "the platform did not answer the admission beat. "
                : "another turn owns this session. ") +
            `No pool resolve, no eviction.\n`,
        );
        // Stops the heartbeat interval and releases the credential lease. Its final
        // `is_running: false` beat is turn-scoped server-side, and refused outright when the
        // turn is bound to another replica, so it cannot clear the live turn's `running` lock
        // or stamp its own turn id on the session row.
        await watchdog.release().catch(() => {});
        unregisterExecution(sessionId, turnId);
        liveEmit({
          type: "error",
          message: refusal.message,
          code: refusal.code,
        });
        writeRecord({
          kind: "result",
          result: {
            ok: false,
            error: refusal.message,
            errorDetail: refusal.detail,
            events: [],
          },
        });
        res.end();
        return;
      }

      // RECORD LOG. A loss an earlier turn on this runner could not report (the report usually
      // fails in the same outage) is reported now, with this turn's credential, so a turn on
      // another runner refuses to rebuild from the log too. Reconstruction below refuses on the
      // local mark.
      await reportPendingRecordsIncomplete(sessionId, turnId, watchdog.credential);

      // A refused contender must never replace the admitted execution's Stop handle.
      registerExecution({
        projectId: projectScopeFor(request, undefined)?.id,
        sessionId,
        turnId,
        startedAt: Date.now(),
        abort: (reason = USER_STOP_ABORT_REASON) => controller.abort(reason),
      });

      // From here on, a 403 on any session call of this turn (a record write, a heartbeat, the
      // record-log read) means the caller lost access to the project: end the turn now. The
      // outcome is rewritten to `access_denied` below, once the run has stopped.
      stopAccessWatch = watchAccessDenied(sessionId, turnId, () => {
        controller.abort(ACCESS_DENIED_ABORT_REASON);
        markInterrupted?.("the caller lost access to the project");
      });

      // Admitted. Tell the client which execution it is watching, before anything else streams.
      //
      // The runner mints the turn id (`resolveTurnId`), and until now it never told anyone: the
      // client's `start` frame is built and sent before the runner replies at all, so it cannot
      // carry a runner-minted id. That is why `expected_execution_id` on the public Cancel has had
      // no first-party caller able to fill it — a Stop could only mean "whatever is running now",
      // never "the turn I was watching". This is the earliest frame that can carry it.
      //
      // Deliberately on `liveEmit`, not the persisting emitter that replaces it below: this is
      // transport correlation, not conversation, and it must never become a session record.
      //
      // Acceptance rides the same frame for the same reason, and lands here rather than at the
      // top of the request so it can never precede the admission verdict.
      emitSessionAccepted();
      liveEmit({ type: "turn", turnId });

      // The session's answered approval rows, read once for the whole turn, before the
      // coordinator picks the warm or the cold path. They are the only source of an approval
      // decision this turn takes.
      approvalRows = await loadTurnApprovalRows(
        sessionId,
        platformCredentialForRequest(request),
        klog,
      );
      // A new turn supersedes any prior turn's unanswered gate: cancel stale pending
      // interactions (sparing this turn's own, plus the parked set a verified answer resumes
      // live, whose unanswered gates stay parked). Best-effort, never blocks the turn.
      const exemptTokens = liveResumeExemptTokens(request, approvalRows);
      void cancelStaleInteractions(
        sessionId,
        turnId,
        exemptTokens,
        watchdog.credential,
      );
      // Deny-set from THIS run's typed credential material (model connection credentials +
      // materialized environment values + MCP connection credentials) and the run credential —
      // not process env, which never holds them. A credential value a model echoes back must
      // never reach the durable session records unredacted.
      const {
        emit: persistingEmit,
        persist,
        flush,
      } = buildPersistingEmitter(
        sessionId,
        watchdog.credential,
        liveEmit,
        seedForRun(request),
        turnId,
        request.runContext?.trace?.span_id,
      );
      // Record the inbound user turn first so the session record is the full conversation, not just
      // agent output. Guard on `tailIsFreshUserMessage`: an approval RESUME's tail is the tool_result
      // envelope, so it must not re-persist the ORIGINAL prompt as a duplicate user row. The guard
      // writes the prompt only on the turn that first introduced it.
      if (tailIsFreshUserMessage(request)) {
        persist(
          {
            type: "message",
            text: turn.text,
            attachments: turn.attachments,
            ...(turn.message && Object.hasOwn(turn.message, "display_content")
              ? { display_content: turn.message.display_content }
              : {}),
          },
          "user",
        );
        if (turn.attachments.length > 0) {
          // A failed claim is accepted as graceful loss: the worst case is that the sweeper
          // reclaims the attachment and cold replay renders it as no longer available.
          await claimAttachments(
            sessionId,
            turn.attachments.map((attachment) => attachment.attachmentId),
            watchdog.credential,
          );
        }
      }
      emitFn = (event) => {
        if (event.type === "done") terminalRecordEmitted = true;
        persistingEmit(event);
      };
      flushPersist = flush;
      persistError = (message, code) =>
        persist({ type: "error", message, ...(code ? { code } : {}) }, "agent");
      persistTerminal = (stopReason) => {
        terminalRecordEmitted = true;
        persist(
          {
            type: "done",
            ...(stopReason === "cancelled" ? { stopReason } : {}),
          },
          "agent",
        );
      };
    }
  } catch (error) {
    stopAccessWatch?.();
    if (aliveWatchdog) await aliveWatchdog.release().catch(() => {});
    if (sessionOwned) unregisterExecution(sessionId, turnId);
    throw error;
  }

  let result: AgentRunResult;
  let teardownCompleted = true;
  // A harness that runs in this process dies with it, so a shutdown interrupts its turn like a
  // displacement does, with a grace short enough to write the terminal record before the
  // process exits. Other providers keep the shared settle path unchanged.
  const harnessInRunner = sandboxProviderTraits(resolveSandboxProviderId(request)).harnessInRunner;
  const activeTurn = harnessInRunner ? registerActiveTurn() : undefined;
  try {
    // Not a bare `await run(...)`: an await inside the run that never settles would keep this
    // function parked forever, and with it the terminal record below AND the alive watchdog's
    // release in the `finally` — the turn would announce `running=true` every 30s for good.
    // `awaitTurnOrAbandon` returns either the run's own result or a reason to write one
    // without it, so this request always produces exactly one terminal outcome.
    const outcome = await awaitTurnOrAbandon({
      run: run(request, gatedEmit, controller.signal, {
        clientGone: () => clientDisconnected,
        credentialLease: aliveWatchdog?.credentialLease,
        ...(approvalRows ? { approvalRows } : {}),
      }),
      abort: () => controller.abort(),
      interrupted: activeTurn
        ? Promise.race([activeTurn.shuttingDown, ...(sessionOwned && interrupted ? [interrupted] : [])])
        : sessionOwned
          ? interrupted
          : undefined,
      limits: inRunnerLimits(
        resolveTurnSettleLimits((message) => process.stderr.write(`${message}\n`)),
        !!activeTurn,
      ),
      log: (message) => process.stderr.write(`${message}\n`),
    });
    if (outcome.settled) {
      result = outcome.value;
      // Read the flag the RUN left BEFORE the persistence block below: `persistTerminal` sets
      // `terminalRecordEmitted` as a side effect, so a later read cannot tell a record the run
      // emitted from one this request has just written. The Stop rewrite further down needs the
      // former. Both it and the persistence block read the same Stop label once, here.
      const terminalRecordEmittedByRun = terminalRecordEmitted;
      const userStopped = isUserStopAbort(controller.signal);
      // `runTurn` ended a shutdown cancel with the restart error; the result says so too. A
      // shutdown that caught the turn before `runTurn` (a cold create) gets the same ending from
      // the backstop below.
      const endedByShutdown =
        isRunnerShutdownAbort(controller.signal) &&
        (result.stopReason === "cancelled" || !terminalRecordEmitted);
      if (endedByShutdown) result = { ok: false, error: RUNNER_RESTARTING_MESSAGE };
      // `runTurn` normally emits `done` itself. Acquisition can fail before `runTurn` starts,
      // though, and a cooperative Stop during a cold sandbox create reaches exactly that path.
      // Close any failed run that emitted no terminal record; preserve the Stop marker when the
      // labelled control-plane abort caused it. A genuine acquire failure never reached runTurn's
      // error emitter, so preserve its error before the done backstop instead of making the empty
      // turn look successful. Both records use the same ordered persistence chain as runTurn's
      // emitter.
      if (
        !terminalRecordEmitted &&
        persistTerminal &&
        (!result.ok || userStopped)
      ) {
        if (!userStopped && !result.ok && persistError) {
          persistError(
            result.error ?? "Agent run failed.",
            endedByShutdown
              ? "execution_lost"
              : result.errorDetail?.code === SESSION_TURN_IN_USE_CODE
                ? SESSION_TURN_IN_USE_CODE
                : undefined,
          );
        }
        persistTerminal(userStopped ? "cancelled" : undefined);
      }
      // The live envelope must agree with the transcript. A cooperative Stop that aborted acquire
      // before `runTurn` produced `ok: false` with the aborted-acquire sentence, and
      // `result_from_wire` turns EVERY `ok: false` result into a raised `AgentRunFailed`, which
      // the Vercel adapter renders as a `data-agent-error` frame. So a normal Stop reached an SDK
      // or integration client as `agent_run_failed` ("Agent run failed: Sandbox acquisition was
      // aborted.") while the product screen, reading the persisted `done`, showed "Stopped"
      // (issue #7447, AGE-4508; AWS staging, v0.122.3, cold Daytona sandbox, Stop ~2.5s in).
      // Rewrite the envelope into the shape a post-`runTurn` Stop already returns, so the SDK sees
      // `ok: true` with `stopReason: "cancelled"` and ends with a cancelled finish and no error
      // frame. Existing fields only: no wire field is added, renamed or removed.
      //
      // `cancelSettled` stays ABSENT on purpose. An aborted acquire already destroyed its
      // half-built environment, so there is nothing to park, and `shouldPark` requires
      // `cancelSettled === true`. Absent keeps the teardown the aborted acquire already did.
      //
      // `terminalRecordEmittedByRun` keeps a real failure intact: a run that emitted and persisted
      // its own terminal record (an error and a `done`) keeps its error even when the Stop label
      // also arrives. `endedByShutdown` keeps a shutdown ending with the restart error.
      if (
        userStopped &&
        !endedByShutdown &&
        !terminalRecordEmittedByRun &&
        !result.ok
      ) {
        result = { ok: true, stopReason: "cancelled", events: [] };
      }
    } else {
      // The run is still pending and may never settle. Give the turn the ending the runner
      // owes it, and let the abandoned run keep its own teardown if it ever unwinds.
      turnClosed = true;
      teardownCompleted = false;
      endAbandonedTurn(turnId);
      const message = `${ABANDONED_TURN_MARKER}: ${outcome.reason}`;
      process.stderr.write(
        `[sessions] ABANDONED session=${sessionId ?? "-"} turn=${turnId ?? "-"}: ${outcome.reason}\n`,
      );
      // For an in-process harness the transcript and the caller get the sentence a person can
      // act on; the marker stays in the log above. Other providers keep the marker.
      const reported = harnessInRunner ? abandonedTurnMessage(outcome.reason, request.harness ?? "agent") : message;
      if (persistError) persistError(reported, "execution_lost");
      result = { ok: false, error: reported };
    }
    // Drain the terminal backstop or abandonment marker and all prior persists before the
    // sandbox tears down.
    if (flushPersist) await flushPersist();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Stack stays server-side; the message alone goes on the wire and into the transcript.
    // Server-side is still a sink: an escaping error can capture this run's live credentials
    // in its message/stack (an auth failure echoing the key, a dumped env), so the stack runs
    // through the run's own deny-set before it reaches stderr — same seed the persisting
    // emitter uses (`seedForRun(request)`), keeping the log shape intact with values scrubbed.
    if (err instanceof Error && err.stack) {
      console.error(seedForRun(request).redactString(err.stack, "stderr"));
    }
    // A throw escaping run() itself (outside the engine's own try/catch) emitted no error
    // event — persist it here as the backstop. A shutdown that aborted the turn before it wrote a
    // terminal record ends it with the restart error, as the settled path above does, so the
    // client offers to retry it. A turn that already wrote `done` keeps its ending.
    const endedByShutdown =
      isRunnerShutdownAbort(controller.signal) && !terminalRecordEmitted;
    const userStopped = isUserStopAbort(controller.signal);
    // Same read-before-write as the settled branch: `persistTerminal` below sets the flag.
    const terminalRecordEmittedByRun = terminalRecordEmitted;
    const reported = endedByShutdown ? RUNNER_RESTARTING_MESSAGE : message;
    // A cooperative Stop that aborted acquire BEFORE `acquireEnvironmentOnce`'s try block
    // (environment.ts ~460/~467) throws out of the whole run and lands here, not in the settled
    // branch: neither `coldAndPark` (its try wraps only `engine.runTurn`) nor `awaitTurnOrAbandon`
    // (it rethrows a rejected run) converts the `AcquireAbortedError`. This is the cold-acquire
    // Stop the issue reports, and it used to persist an acquire error AND report `ok: false`, so
    // the client saw the same `agent_run_failed` frame as the settled path. Keep the transcript
    // free of that error and report the cancelled envelope instead (see the settled branch for
    // the full note). A real failure keeps its error: no Stop label, a shutdown, or a terminal
    // record the run already emitted all leave this false.
    // The TYPE is the evidence, and the label only classifies it. A Stop label alone is not
    // enough here: an unrelated throw that lands while the Stopped flag happens to be set (the
    // pool's `PREVIOUS_TEARDOWN_STUCK_MESSAGE` when the previous environment's teardown ran past
    // its budget, a stuck mount, a provider refusal) must keep its own error. Reading only the
    // label would persist a cancellation and report success, hiding an infrastructure fault as a
    // user action. `AcquireAbortedError` is the one type acquire raises when its turn signal
    // fires, so `instanceof` is what separates the Stop from everything else that can reach this
    // branch. The label stays, because the same error class also covers a client disconnect and a
    // runner shutdown, and neither of those is a Stop.
    const stoppedBeforeTerminal =
      err instanceof AcquireAbortedError &&
      userStopped &&
      !endedByShutdown &&
      !terminalRecordEmittedByRun;
    if (persistError && !stoppedBeforeTerminal) {
      persistError(reported, endedByShutdown ? "execution_lost" : undefined);
    }
    if (!terminalRecordEmitted && persistTerminal) {
      // Keyed on the same verdict, never on the bare Stop label: the transcript's ending has to
      // agree with the live envelope above, and a real failure must not be written down as a
      // cancellation just because a Stop arrived beside it.
      persistTerminal(stoppedBeforeTerminal ? "cancelled" : undefined);
    }
    if (flushPersist) await flushPersist().catch(() => {});
    result = stoppedBeforeTerminal
      ? { ok: true, stopReason: "cancelled", events: [] }
      : { ok: false, error: reported };
  } finally {
    // The drain is the only place that knows whether this turn's records all landed. A dropped
    // record means the log no longer represents the conversation, so mark the session: a later
    // turn must fail rather than rebuild model context from a log with a hole in it.
    if (sessionOwned && sessionId) {
      const dropped = takePersistFailures(sessionId);
      if (dropped > 0) {
        // Before the watchdog release below, so the flag is on the log before another turn on
        // this session can be admitted, on this runner or any other.
        await reportRecordsIncomplete(
          sessionId,
          turnId,
          aliveWatchdog?.credential ?? (() => runCredential(request)),
        );
        process.stderr.write(
          `[sessions] records INCOMPLETE session=${sessionId} dropped=${dropped}; ` +
            `reconstruction disabled for this session\n`,
        );
      }
    }
    // The caller lost access while the turn ran. Whatever the run ended with (a cancel from the
    // abort, an abandoned run, a failed step), the turn's outcome is that, said plainly. Nothing
    // is persisted for it: the platform refuses this credential's writes.
    if (sessionOwned && accessDenied(sessionId, turnId)) {
      if (!accessDeniedEventEmitted)
        liveEmit({ type: "error", message: ACCESS_DENIED_MESSAGE, code: ACCESS_DENIED_CODE });
      result = {
        ok: false,
        error: ACCESS_DENIED_MESSAGE,
        errorDetail: accessDeniedDetail(),
        events: [],
      };
    }
    stopAccessWatch?.();
    if (aliveWatchdog) await aliveWatchdog.release().catch(() => {});
    // Same `finally` as the watchdog release, so a run that threw still leaves the registry
    // clean. Scoped to this turn id, so a turn that finishes after its successor registered
    // cannot unregister the successor.
    if (sessionOwned) unregisterExecution(sessionId, turnId, teardownCompleted);
    activeTurn?.done();
  }

  // Streaming delivered the events live, so don't echo them in the terminal record.
  writeRecord({ kind: "result", result: { ...result, events: [] } });
  res.end();
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Normalize `/kill`'s `projectId` to `undefined` for both absent and whitespace-only input. A
 * blank string surviving as `""` would make `poolKeyFor` and `destroyInFlightSandboxesForSession`
 * disagree on scope: the former forms no pool key from an empty project id (so keepalive pool
 * entries are NOT destroyed), while the latter treats `""` as "no project filter" and still
 * destroys every in-flight sandbox for the session regardless of project.
 */
export function normalizeKillProjectId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** `/kill`'s payload is `{ sessionId, projectId }` — a few hundred bytes at most. */
const KILL_BODY_MAX_BYTES = 16 * 1024;

/** Thrown by `readBodyCapped` when the request exceeds `maxBytes`; the caller maps it to 413. */
class BodyTooLargeError extends Error {}

/** Same streaming byte-count-and-reject shape as tool-mcp-http.ts's `readBody`, so a caller
 *  cannot force the runner to buffer an arbitrarily large body before JSON parsing. */
function readBodyCapped(
  req: IncomingMessage,
  maxBytes: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new BodyTooLargeError("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** The route prefix every subscription-login request shares. */
const SUBSCRIPTION_LOGIN_ROUTE = "/subscription-login/attempts";

/** The start body is `{ provider, projectId | organizationId, secretId }`. */
const SUBSCRIPTION_LOGIN_BODY_MAX_BYTES = 4 * 1024;

/**
 * The attempt id inside a subscription-login URL, or undefined for the collection route.
 *
 * Parsed off the pathname with the query string dropped, so `?x=1` cannot smuggle a second
 * segment, and rejected when it is not a single segment — an id is a uuid this runner minted, and
 * anything with a slash in it is a caller probing for a different route.
 */
function subscriptionLoginAttemptId(
  url: string | undefined,
): string | undefined {
  const path = (url ?? "").split("?")[0];
  if (!path.startsWith(`${SUBSCRIPTION_LOGIN_ROUTE}/`)) return undefined;
  const rest = path.slice(SUBSCRIPTION_LOGIN_ROUTE.length + 1);
  if (!rest || rest.includes("/")) return undefined;
  try {
    return decodeURIComponent(rest);
  } catch {
    // A malformed escape such as `%ZZ` is not an id this runner minted, so it reads as 404.
    return undefined;
  }
}

/**
 * Serve the two device-login routes: start, and stop.
 *
 * The response bodies are the runner half of the contract in
 * `docs/design/hosted-subscription-connections/implementation-contract.md` section 2. The API
 * translates them for the browser; it is the only caller. There is no read route: the pod whose
 * provider poll ends reports the outcome to the API, so no request has to find that pod again.
 */
async function handleSubscriptionLoginRoute(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const path = (req.url ?? "").split("?")[0];
  const attempts = subscriptionLoginAttempts();
  // The start answer carries a user code, so no answer on this route may be cached.
  res.setHeader("cache-control", "no-store");

  if (req.method === "POST" && path === SUBSCRIPTION_LOGIN_ROUTE) {
    let body: {
      provider?: unknown;
      projectId?: unknown;
      organizationId?: unknown;
      secretId?: unknown;
    };
    try {
      const raw = await readBodyCapped(req, SUBSCRIPTION_LOGIN_BODY_MAX_BYTES);
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return send(res, 413, { ok: false, error: err.message });
      }
      return send(res, 400, { ok: false, error: "Invalid JSON" });
    }
    const provider =
      typeof body.provider === "string" ? body.provider.trim() : "";
    if (provider !== SUBSCRIPTION_LOGIN_PROVIDER) {
      return send(res, 400, {
        ok: false,
        error: `provider must be '${SUBSCRIPTION_LOGIN_PROVIDER}'`,
      });
    }
    // Where the outcome goes. Without them the loop could not report, and the user's poll would
    // wait out the provider's whole window for nothing.
    // A project's login names its project; an organization's login (M5) names its organization.
    const projectId = readRequiredId(body.projectId);
    const organizationId = readRequiredId(body.organizationId);
    const secretId = readRequiredId(body.secretId);
    if (!secretId || Boolean(projectId) === Boolean(organizationId)) {
      return send(res, 400, {
        ok: false,
        error:
          "secretId and exactly one of projectId and organizationId are required",
      });
    }
    try {
      const view = await attempts.start(
        provider,
        organizationId
          ? { organizationId, secretId }
          : { projectId: projectId as string, secretId },
      );
      // The API keeps this pod's own address on the attempt, so a cancel reaches the pod that
      // runs the provider poll rather than whichever pod the Service URL picks. The id lets the
      // API check, before the cancel, that the address still belongs to this pod.
      return send(res, 200, {
        ...view,
        replicaAddress: REPLICA_ADDRESS,
        replicaId: REPLICA_ID,
      });
    } catch (err) {
      // `start` already reduced the provider's message to a short reason word.
      return send(res, 502, {
        ok: false,
        error: err instanceof Error ? err.message : "subscription login failed",
      });
    }
  }

  const attemptId = subscriptionLoginAttemptId(req.url);
  if (!attemptId) return send(res, 404, { ok: false, error: "Not found" });

  if (req.method === "DELETE") {
    attempts.cancel(attemptId);
    // Idempotent: a repeated delete, one for an id that already ended, or one for an id another
    // pod holds is still 204.
    res.writeHead(204);
    res.end();
    return;
  }

  return send(res, 405, { ok: false, error: "Method not allowed" });
}

/** `/cancel`'s payload is five short strings. */
const CANCEL_BODY_MAX_BYTES = 16 * 1024;

/** A non-empty trimmed string, or null. Used for every id `/cancel` reads. */
function readRequiredId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Does the keep-alive pool hold this session parked awaiting an approval?
 *
 * A Stop against a parked approval has no entry in the execution registry, because no turn is
 * running. Without this lookup the runner would answer 404 for exactly the case that has no
 * control channel at all today: a parked session stops heartbeating, so the only existing Stop
 * signal never reaches it.
 */
function parkedSessionControl(
  projectId: string,
  sessionId: string,
): ParkedSessionControl | undefined {
  const key = `${projectId}:${sessionId}`;
  for (const provider of Object.keys(
    keepalivePools,
  ) as KeepaliveProviderName[]) {
    const control = parkedControlAt(keepalivePools[provider], provider, key);
    if (control) return control;
  }
  return undefined;
}

/** Every approval-parked session this process holds, in every pool. */
export function parkedSessionControls(
  pools: Record<
    KeepaliveProviderName,
    SessionPool<SessionEnvironment>
  > = keepalivePools,
): ParkedSessionControl[] {
  return (Object.keys(pools) as KeepaliveProviderName[]).flatMap((provider) =>
    pools[provider]
      .keys()
      .map((key) => parkedControlAt(pools[provider], provider, key))
      .filter((control) => control !== undefined),
  );
}

function parkedControlAt(
  pool: SessionPool<SessionEnvironment>,
  provider: KeepaliveProviderName,
  key: string,
): ParkedSessionControl | undefined {
  const parked = pool.get(key);
  if (!parked || parked.state !== "awaiting_approval") return undefined;
  return {
    turnId: parked.environment.parkedTurnId,
    stop: async () => {
      // Checkout makes the transition exclusive: a racing request cannot consume the same
      // permission gate while Stop is releasing it.
      const live = pool.checkoutApproval(key);
      if (!live) throw new Error("parked approval was already checked out");
      await stopParkedApprovalSession({
        environment: live.environment,
        repark: () =>
          pool.repark(
            live,
            {
              historyFingerprint: live.historyFingerprint,
              historyAsserted: live.historyAsserted,
              credentialEpoch: live.credentialEpoch,
            },
            keepaliveConfigs[provider].stoppedTtlMs ??
              keepaliveConfigs[provider].ttlMs,
          ),
        teardown: () =>
          pool.evictIfCurrent(live, "stop-approval-failed", "failed-turn"),
      });
    },
  };
}

interface StopParkedApprovalSessionInput {
  environment: SessionEnvironment;
  repark: () => Promise<boolean>;
  teardown: () => Promise<void>;
  /** Test seams; production uses the operator-configured bound and a real timer. */
  cancelSettleMs?: number;
  wait?: (ms: number) => Promise<void>;
}

/** Reject and cancel a parked prompt before exposing its environment as idle again. */
export async function stopParkedApprovalSession(
  input: StopParkedApprovalSessionInput,
): Promise<void> {
  const env = input.environment;
  const gates = [...env.parkedApprovals.values()];
  try {
    await Promise.all(
      gates.map((gate) =>
        env.session.respondPermission(gate.permissionId, "reject"),
      ),
    );
    const cancel = await cancelHarnessTurn({
      sandbox: env.sandbox,
      sessionId: env.session?.id,
      promptPromise: gates[0]?.promptPromise,
      timeoutMs: input.cancelSettleMs ?? resolveCancelSettleMs(),
      log: env.logger,
      wait: input.wait,
    });
    if (cancel.requested) env.sessionDestroyRequested = true;
    if (!cancel.settled && cancel.requested) {
      // The ACP cancel WAS sent but the harness did not confirm it inside the budget. The prompt
      // may still be open, so fail closed rather than present a possibly-running turn as idle.
      throw new Error("parked approval harness cancel did not settle");
    }
    if (!cancel.settled) {
      // No ACP cancel could be SENT: a local runtime whose sandbox client has no `cancelSession`
      // (`stage=harness_cancel sent=false reason=client-has-no-cancelSession`). The reject above
      // is still the stop signal for a parked approval, which runs no turn, and a Stop must NEVER
      // evict the warm sandbox. So repark it warm, exactly as the reject-then-repark path did
      // before the ACP cancel was added, instead of tearing it down and reporting a failed Stop.
      env.logger(
        "stage=parked_stop reject-only (client has no cancelSession); reparking warm",
      );
    }

    env.parkedApprovals.clear();
    env.parkedApproval = undefined;
    env.parkedApprovedExecutions?.clear();
    env.approvalGateCount = 0;
    env.nonParkablePauseCount = 0;
    env.commitAuthorization = undefined;
    env.clearTurn();
    // The paused turn wrote its turn-log row and will never be resumed, so its index is spent.
    // A paused turn records nothing, so without this the next fresh prompt on this warm
    // environment would take the same index, and the turn-start write refuses a fresh prompt on
    // a written index.
    if (env.sessionId && env.continuityTurnIndex !== undefined) {
      const store = env.deps.sessionContinuityStore ?? sessionContinuityStore;
      store.restoreLatestTurn(env.sessionId, env.continuityTurnIndex);
    }
    if (!(await input.repark())) {
      throw new Error("released approval could not return to the pool");
    }
  } catch (error) {
    // A partly released or unsettled prompt is not safe to present as idle. Fail closed through
    // the normal teardown path; applyCommand reports the failed outcome.
    await input.teardown();
    throw error;
  }
}

/** Build the HTTP request listener around a given engine runner (the testable seam). */
export function createRequestListener(
  run: RunAgent,
  killLabelledSandboxes: KillSessionSandboxes = killSessionSandboxesByLabel,
  killDeadlineMs: number = KILL_DEADLINE_MS,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/health") {
        // A caller that holds a pod address checks this id against the turn's binding before
        // it sends a token there: Kubernetes can give a dead pod's IP to another pod.
        return send(res, 200, { ...runnerInfo(), replicaId: REPLICA_ID });
      }

      // Deployment state, not project data — but it is still operator state, so it sits behind the
      // same token gate as /kill and /stream. /health stays the only unauthenticated route.
      if (req.method === "GET" && req.url === "/subscription-status") {
        if (!isAuthorized(req)) {
          return send(res, 401, { ok: false, error: "Unauthorized" });
        }
        return send(res, 200, await subscriptionStatusResponse());
      }

      // Device-code login for a hosted subscription connection. Same token gate as the routes
      // above: the caller is the API, never a browser, and the login never leaves this hop except
      // as the API's own stored secret. See `subscription-login-attempts.ts` for why an attempt is
      // a running promise here and its outcome a record at the API.
      if (req.url?.startsWith(SUBSCRIPTION_LOGIN_ROUTE)) {
        if (!isAuthorized(req)) {
          return send(res, 401, { ok: false, error: "Unauthorized" });
        }
        return await handleSubscriptionLoginRoute(req, res);
      }

      if (req.method === "POST" && req.url === "/kill") {
        if (!isAuthorized(req)) {
          return send(res, 401, { ok: false, error: "Unauthorized" });
        }
        // One deadline for all the work of this kill, started when the kill begins, so the route
        // answers while the api still waits and no label sweep starts after that wait has ended.
        // Node unrefs this timer, so a pending deadline never holds the process open.
        const deadline = AbortSignal.timeout(killDeadlineMs);
        // Scoped, idempotent, best-effort: both sessionId and projectId are required so the
        // pool-key drain and the in-flight sandbox sweep agree on exactly one tenant's session
        // (pool keys are always project-scoped; see `poolKeyFor`).
        let killBody: { sessionId?: unknown; projectId?: unknown };
        try {
          const raw = await readBodyCapped(req, KILL_BODY_MAX_BYTES);
          killBody = raw.trim() ? JSON.parse(raw) : {};
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            return send(res, 413, { ok: false, error: err.message });
          }
          return send(res, 400, {
            ok: false,
            error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        const sessionId =
          typeof killBody.sessionId === "string"
            ? killBody.sessionId.trim()
            : "";
        const projectId = normalizeKillProjectId(killBody.projectId);
        if (!sessionId || !projectId) {
          return send(res, 400, {
            ok: false,
            error:
              "sessionId and projectId are both required: /kill must be scoped to exactly one tenant's session",
          });
        }
        const scope = poolKeyFor(
          { sessionId, runContext: { project: { id: projectId } } },
          projectId,
        );
        // A pool teardown has no bound of its own, so the drain is raced against the deadline.
        // A drain that loses keeps going in the background.
        const drain = (async () => {
          await Promise.all(
            Object.values(keepalivePools).map((pool) =>
              scope ? pool.destroy(scope.key, "kill") : Promise.resolve(),
            ),
          );
          await destroyInFlightSandboxesForSession(
            sessionId,
            projectId,
            5000,
            "kill",
          );
          return "drained" as const;
        })();
        const drained = await Promise.race([drain, whenAborted(deadline)]);
        if (drained === "deadline") {
          process.stderr.write(
            `[sandbox-agent] kill: deadline passed during the drain session=${sessionId}; no label sweep, the drain finishes in the background, Daytona removes the rest\n`,
          );
          // The answer has gone, so a later drain failure has only this log.
          drain.catch((error: unknown) => {
            process.stderr.write(
              `[sandbox-agent] kill: background drain failed session=${sessionId}: ${error instanceof Error ? error.message : String(error)}\n`,
            );
          });
          return send(res, 200, { ok: true });
        }
        // The drain above reaches only what this pod holds. The labels reach the rest of the
        // session's sandboxes, whichever pod created them.
        await killLabelledSandboxes({ sessionId, projectId }, deadline);
        return send(res, 200, { ok: true });
      }

      if (req.method === "POST" && req.url === "/cancel") {
        if (!isAuthorized(req)) {
          return send(res, 401, { ok: false, error: "Unauthorized" });
        }
        // Stop the CURRENT TURN and keep the session warm. This is not `/kill`: the sandbox,
        // the native harness session and the keep-alive pool entry all survive, and the next
        // message continues the same conversation.
        //
        // The response is an ACKNOWLEDGEMENT, not an outcome. What happened to the execution
        // goes to the API's outcome route, so settlement has one path on every transport.
        let cancelBody: {
          commandId?: unknown;
          projectId?: unknown;
          sessionId?: unknown;
          targetTurnId?: unknown;
          createdAt?: unknown;
        };
        try {
          const raw = await readBodyCapped(req, CANCEL_BODY_MAX_BYTES);
          cancelBody = raw.trim() ? JSON.parse(raw) : {};
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            return send(res, 413, { ok: false, error: err.message });
          }
          return send(res, 400, {
            ok: false,
            error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        const commandId = readRequiredId(cancelBody.commandId);
        const cancelSessionId = readRequiredId(cancelBody.sessionId);
        const cancelProjectId = readRequiredId(cancelBody.projectId);
        if (!commandId || !cancelSessionId || !cancelProjectId) {
          return send(res, 400, {
            ok: false,
            error:
              "commandId, sessionId and projectId are all required: a pool key is always project-scoped",
          });
        }
        const command: ControlCommand = {
          id: commandId,
          projectId: cancelProjectId,
          sessionId: cancelSessionId,
          kind: "cancel",
          target: {
            turnId: readRequiredId(cancelBody.targetTurnId),
            expectedTurnId: null,
          },
          createdAt:
            typeof cancelBody.createdAt === "string"
              ? cancelBody.createdAt
              : "",
        };
        if (
          !holdsSession(cancelProjectId, cancelSessionId, parkedSessionControl)
        ) {
          // 404 is ambiguous on purpose and the API disambiguates it: a `not_held` for a
          // session whose row is alive and beating means the call reached the wrong replica.
          return send(res, 404, { ok: false, error: "session not held here" });
        }
        // Answer before the outcome. The applier reports it separately, and a Stop that takes
        // seconds to settle must not hold this request open.
        void applyCommand(command, {
          isParked: parkedSessionControl,
        }).catch(() => {});
        return send(res, 202, { ok: true, replicaId: REPLICA_ID });
      }

      // POST /stream is the productized name; /run is kept as a back-compat alias
      // for one release (the SDK still posts /run). Both share the handler.
      if (
        req.method === "POST" &&
        (req.url === "/stream" || req.url === "/run")
      ) {
        if (!isAuthorized(req)) {
          return send(res, 401, { ok: false, error: "Unauthorized" });
        }

        // A draining pod takes no new turn. A caller that posted to this pod's own address
        // retries once at the Service URL, where another pod takes it.
        if (isDraining()) {
          return send(res, 503, {
            ok: false,
            error: "Runner is shutting down; send the turn to another runner",
          });
        }

        // Per-box admission gate: reject before doing any work when this replica
        // is already at its in-flight limit. Reserve the slot for the whole run and release
        // it in `finally`, whichever path (streaming or one-shot) is taken.
        const limit = concurrencyLimit();
        if (inFlight >= limit) {
          return send(res, 429, {
            ok: false,
            error: `Runner at capacity (${limit} concurrent runs)`,
          });
        }
        inFlight += 1;
        try {
          const raw = await readBody(req);
          let request: AgentRunRequest;
          try {
            request = raw.trim() ? (JSON.parse(raw) as AgentRunRequest) : {};
          } catch (err) {
            return send(res, 400, {
              ok: false,
              error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
            });
          }

          // Before anything reads `request.sandbox`: the session record, the keep-alive pool and
          // the run plan all see the provider that runs.
          applySandboxRouting(request, logSandboxRouting);
          routeGatewayInNetwork(request, logSandboxRouting);

          const wantsStream = (req.headers["accept"] ?? "").includes(
            "application/x-ndjson",
          );
          if (wantsStream) {
            await runAndStream(req, res, request, run);
            return;
          }

          // DEVELOPMENT-ONLY: the one-shot JSON path. The live agent always requests NDJSON
          // (Accept: application/x-ndjson) and the SDK coalesces the batch result from the
          // stream. This coalesced JSON response is kept only for local debugging of /run; no
          // live caller hits it. Do not build new behavior on this branch.
          const oneShotApiBase = apiBaseFromRequest(request);
          const result = oneShotApiBase
            ? await runWithRequestApiBase(oneShotApiBase, () => run(request))
            : await run(request);
          return send(res, result.ok ? 200 : 500, result);
        } finally {
          inFlight -= 1;
        }
      }

      return send(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      // Only .message goes on the wire: the raw thrown value (even via String()) is
      // stack-trace-tainted to CodeQL, and the stack itself stays server-side.
      const message = err instanceof Error ? err.message : "Internal error";
      console.error(err instanceof Error ? (err.stack ?? err.message) : err);
      return send(res, 500, { ok: false, error: message });
    }
  };
}

/** Create the sidecar HTTP server. Defaults to the real engine dispatch; tests pass a fake. */
export function createAgentServer(
  run: RunAgent = runAgent,
  killLabelledSandboxes?: KillSessionSandboxes,
  killDeadlineMs?: number,
): Server {
  return createServer(
    createRequestListener(run, killLabelledSandboxes, killDeadlineMs),
  );
}

/**
 * Register a shutdown handler that drains the process and best-effort deletes its sandbox(es)
 * before exit.
 *
 * Without this, `docker stop` (SIGTERM) kills the process while the per-run `finally` in
 * `runSandboxAgent` is still waiting on the harness — so the sandbox it created is never deleted
 * and leaks (a Daytona credit-burner).
 *
 * The drain flag goes up before any cleanup starts, so `/run` and `/stream` refuse new turns
 * from the first moment, whatever the cleanup does (see `lifecycle/shutdown.ts`).
 *
 * It is timeout-bounded so it can NEVER hang shutdown: every step of the cleanup races its own
 * timeout, and if the SIGTERM grace period elapses the orchestrator's SIGKILL ends the process
 * anyway (the Daytona auto-stop backstop in `provider.ts` covers that unreachable case). The
 * handler installs once and is idempotent against a repeated signal.
 *
 * Injectable (`onCleanup` / `exit`) so a test can drive it without killing the test process.
 */
export function registerShutdownHandler({
  onCleanup = destroyInFlightSandboxes,
  exit = (code: number) => process.exit(code),
  signals = ["SIGTERM", "SIGINT"] as const,
}: {
  onCleanup?: (timeoutMs?: number) => Promise<void>;
  exit?: (code: number) => void;
  signals?: readonly NodeJS.Signals[];
} = {}): void {
  let shuttingDown = false;
  const handle = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return; // a second signal must not race a second cleanup
    shuttingDown = true;
    beginDrain();
    process.stderr.write(
      `[sandbox-agent] received ${signal}, draining and cleaning up sandboxes\n`,
    );
    void onCleanup()
      .catch(() => {})
      .finally(() => exit(0));
  };
  for (const signal of signals) process.on(signal, handle);
}

/**
 * The last shutdown step: delete every sandbox this process holds, idle, parked and in flight.
 * Both pool reasons delete: no other process reconnects to a sandbox this one created, so a
 * stopped one would only wait for Daytona's autodelete.
 */
export async function tearDownHeldSandboxes(
  pools: readonly SessionPool<SessionEnvironment>[] = Object.values(keepalivePools),
  destroyInFlight: (
    timeoutMs: number,
    reason: TeardownReason,
  ) => Promise<void> = destroyInFlightSandboxes,
  abandonLogins: () => Promise<void> = abandonSubscriptionLogins,
  flushSecretCleanups: () => Promise<void> = () =>
    flushPendingDaytonaSecretCleanups(undefined, (message) =>
      process.stderr.write(`[sandbox-agent] ${message}\n`),
    ),
): Promise<void> {
  // While the API is still reachable: an in-process turn the cancel step did not end writes its
  // ending, so no client waits on a turn this process will never finish; and a device login whose
  // provider poll this process holds is reported failed, so its user can start again at once.
  // Both run after the drain wait, so a turn or a sign-in that finished during it reported its
  // own outcome; a sign-in report still on its way is waited for in the same bound. They run side
  // by side, so the login report adds no time to the shutdown.
  await Promise.all([
    endActiveTurns(RUNNER_SHUTDOWN_REASON, SHUTDOWN_TURN_END_BUDGET_MS),
    abandonLogins().catch(() => {}),
  ]);
  await Promise.all(
    pools.map((pool) =>
      pool.destroyAll(
        SHUTDOWN_DELETE_BUDGET_MS,
        "shutdown-idle",
        "shutdown-in-flight",
      ),
    ),
  );
  await destroyInFlight(SHUTDOWN_DELETE_BUDGET_MS, "shutdown-in-flight");
  // A sandbox stopped outside the pools (an idle-expiry stop, or a turn with keep-alive off) is
  // held only by its process-local cleanup timer. Run those cleanups now, or the Secrets they
  // would delete outlive this process. Last of the sweeps, so a sandbox the sweeps above deleted
  // already left the registry.
  await withinBudget(flushSecretCleanups().catch(() => {}), SHUTDOWN_DELETE_BUDGET_MS);
  // A command sandbox whose environment already left the pool is still held by the in-process
  // provider. Its delete, like the ones above, runs in the background; let them all reach Daytona
  // before exit.
  await inProcessProvider?.then(
    (provider) => {
      provider.deleteUnheld();
      return provider.settle(SHUTDOWN_INPROCESS_SETTLE_MS);
    },
    () => {},
  );
}

// Only run as a server when this file is the process entry (`tsx src/server.ts`); importing
// it (e.g. from a test) is inert.
if (isEntrypoint(import.meta.url)) {
  // The sandbox-agent SDK can reject a background promise (e.g. an adapter install or the Daytona
  // preview SSE failing) outside any awaited path. Node's default turns that into an
  // uncaught exception that kills the whole process — taking every in-flight request with
  // it (the caller sees "Server disconnected"). Log and keep serving instead; the failing
  // run still returns its own error to its caller.
  process.on("unhandledRejection", (reason) => {
    process.stderr.write(
      `[sandbox-agent] unhandledRejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}\n`,
    );
  });
  process.on("uncaughtException", (err) => {
    process.stderr.write(
      `[sandbox-agent] uncaughtException: ${err.stack ?? err.message}\n`,
    );
  });

  // Parse and validate the operator configuration ONCE before listening. An invalid
  // configuration (empty/unknown provider list, default not enabled, Daytona enabled without a
  // credential, mutually exclusive artifact, invalid lifecycle values) fails startup here. Log
  // one redacted summary, then bridge the typed Daytona credential into the ambient names the
  // vendored SDK reads during sandbox creation.
  let runnerConfig = loadRunnerConfig();

  // BEFORE ANY DAEMON CAN START, which is why it sits at boot rather than in the acquire path:
  // the daemon reads its data dir when the first run spawns it, and under a HOME override the
  // image's pinned Codex adapter is not there. Seeding it is what stops the daemon cold-installing
  // a floating adapter and wedging the session open. Never throws. See `adapter-seed.ts`.
  seedPinnedAgentProcesses();

  // On SIGTERM (a deploy, a node drain, `docker stop`) or Ctrl-C (SIGINT): refuse new turns,
  // let running ones finish, cancel the rest with a settled wait, then delete every sandbox this
  // process holds (the per-run teardown never runs on a process kill).
  const shutdownWaitMs = runnerConfig.server.shutdownWaitSeconds * 1000;
  registerShutdownHandler({
    onCleanup: () =>
      drainThenTearDown({
        waitMs: shutdownWaitMs,
        busy: hasRunningWork,
        cancelRunning: () =>
          cancelExecutions(liveExecutions(), shutdownCancelBudgetMs()),
        cancelParked: () =>
          cancelParkedPrompts(parkedSessionControls(), shutdownCancelBudgetMs()),
        tearDown: () => tearDownHeldSandboxes(),
      }),
  });
  // The shared token is required to SERVE, but not to parse config: the per-request config reads
  // (provider defaults) must not depend on an auth secret. So it is asserted here, at the one
  // boundary that exposes the HTTP surface, and nowhere else.
  assertRunnerToken(runnerConfig.server.token);
  try {
    assertProvidersSandboxed(runnerConfig.providers);
  } catch (error) {
    process.stderr.write(
      `[sandbox-agent] refusing to start: event=unsandboxed_provider_refused providers=${JSON.stringify(runnerConfig.providers.enabled.join(","))} setting=AGENTA_UNSANDBOXED_CODE_ALLOWED\n`,
    );
    throw error;
  }
  if (runnerConfig.providers.enabled.includes(INPROCESS)) {
    const { assertInProcessEnvironment } = await import("./engines/inprocess/index.ts");
    runnerConfig = replaceRunnerConfig(
      assertInProcessEnvironment(runnerConfig, process.env, (message) =>
        process.stderr.write(`[sandbox-agent] WARNING: ${message}\n`),
      ),
    );
  }
  process.stderr.write(
    `[sandbox-agent] ${runnerConfigSummary(runnerConfig)}\n`,
  );
  // ChatGPT logins no run used for a week leave the runner's state dir (the API keeps the login
  // of record); a login a session holds stays.
  startSubscriptionHomeSweeper(join(runnerStateDir(), "subscriptions"), (message) => process.stderr.write(`${message}\n`));

  if (runnerConfig.providers.enabled.includes("local")) {
    const problem = rootRunnerProblem();
    if (problem) process.stderr.write(`[sandbox-agent] WARNING: ${problem}\n`);
  }

  createAgentServer().listen(
    runnerConfig.server.port,
    runnerConfig.server.host,
    () => {
      process.stderr.write(
        `[sandbox-agent] http server listening on ${runnerConfig.server.host}:${runnerConfig.server.port}\n`,
      );
      if (!publicApiBaseConfigured()) {
        const internalApiUrl = envApiUrl("AGENTA_API_INTERNAL_URL");
        const internalApiHost = internalApiUrl
          ? endpointHost(internalApiUrl)
          : "unset";
        process.stderr.write(
          "[sandbox-agent] WARNING: AGENTA_API_URL is not set. Dispatched runs carry this " +
            "deployment's PUBLIC api base in their trace endpoint, so without it the runner " +
            "cannot tell its own api from a third-party collector and cannot attribute the run " +
            "credential. Set AGENTA_API_URL to the public api base (e.g. https://<host>/api); " +
            `AGENTA_API_INTERNAL_URL host (${internalApiHost}) is the ` +
            "in-network hop and does not substitute for it." +
            (internalApiUrl
              ? ""
              : " With neither set, the runner sends its runner token only to the default " +
                "http://api:8000, never to an api base it infers from a run's trace endpoint.") +
            "\n",
        );
      }
      if (insecureEgressAllowed()) {
        process.stderr.write(
          "[sandbox-agent] WARNING: AGENTA_INSECURE_EGRESS_ALLOWED is set: user MCPs may " +
            "target http and private/loopback/metadata hosts. Use only for trusted/single-tenant deployments.\n",
        );
      } else {
        process.stderr.write(
          "[sandbox-agent] Outbound egress is in restricted mode: user MCPs must use https and " +
            "public hosts (private/loopback/link-local/metadata targets are blocked).\n",
        );
      }
    },
  );
}
