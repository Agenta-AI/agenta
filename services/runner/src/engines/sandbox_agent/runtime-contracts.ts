import { InMemorySessionPersistDriver, SandboxAgent } from "sandbox-agent";
import type { PlatformCredentialSource } from "../../sessions/auth.ts";
import type {
  SeededDecision,
  TurnApprovalRows,
} from "../../sessions/interactions.ts";
import type { AgentToolsSetupExec, AgentToolsSetupResult } from "./agent-tools-setup.ts";

import {
  type AgentRunRequest,
  type HarnessCapabilities,
} from "../../protocol.ts";
import { type Responder } from "../../responder.ts";
import type { ClientToolRelay } from "../../tools/client-tool-relay.ts";
import type { ExecutableToolGate } from "../../tools/executable-tool-gate.ts";
import {
  localRelayHost,
  sandboxRelayHost,
  startToolRelay,
} from "../../tools/relay.ts";
import { createSandboxAgentOtel } from "../../tracing/otel.ts";
import type { PiTraceTurnExport } from "../../tracing/pi-trace-turn-export.ts";
import { createAcpFetch } from "./acp-fetch.ts";
import { type ParkedApprovalGateType } from "./acp-interactions.ts";
import type {
  RunDrive,
  signAgentMountCredentials,
  signMountCredentialsBySlug,
} from "./run-drives.ts";
import type { DriveRoot } from "../inprocess/sandbox/sandbox-drive.ts";
import { probeCapabilities } from "./capabilities.ts";
import { awaitCredentialSubstitution } from "./credential-preflight.ts";
import { createToolCallCorrelationIndex } from "./client-tools.ts";
import { buildDaemonEnv, resolveDaemonBinary } from "./daemon.ts";
import { createDaytonaFetch, prepareDaytonaPiAssets } from "./daytona.ts";
import { applyCodexMode } from "./codex-mode.ts";
import { applyModel } from "./model.ts";
import {
  discoverTunnelEndpoint,
  mountHarnessSessionDirs,
  mountStorage,
  mountStorageRemote,
  signSessionMountCredentials,
  unmountStorage,
  type MountCredentials,
} from "./mount.ts";
import { PendingApprovalPauseController } from "./pause.ts";
import { buildSandboxProvider } from "./provider.ts";
import { createRunLimits, resolveRunLimits } from "./run-limits.ts";
import { type BuildRunPlanDeps, type RunPlan } from "./run-plan.ts";
import { readStoredSandboxPointer } from "./sandbox-reconnect.ts";
import {
  appendSessionTurn,
  hydrateHarnessSessionFromDurable,
} from "./session-continuity-durable.ts";
import { type SessionContinuityStore } from "./session-continuity.ts";
import { type InstalledMountExpiries } from "./session-identity.ts";
import type { AppliedEnvironmentState } from "./applied-state.ts";
import type { FacetDigests } from "../../lifecycle/desired-state.ts";
import { type TeardownReason } from "./teardown.ts";
import { uploadToolMcpAssets } from "./tool-mcp-assets.ts";
import { prepareWorkspace } from "./workspace.ts";

type Log = (message: string) => void;

/**
 * What a harness that runs inside this runner process needs to know about the run: the facts a
 * daemon would have read from its own environment and files.
 */
export interface InRunnerRunFacts {
  /** The durable conversation id; undefined for a throwaway run. */
  conversationId: string | undefined;
  projectId: string | undefined;
  credentialMode: string | undefined;
  systemPrompt: string | undefined;
  appendSystemPrompt: string | undefined;
  /** The run's custom sandbox credentials, by environment variable name. */
  sandboxEnvironment: Record<string, string>;
  /** The run's network policy for its shell commands. */
  network: { networkBlockAll: boolean; networkAllowList?: string };
  /** The run's skills on the runner's own disk, where their file modes are intact. */
  skillSources: Array<{ name: string; dir: string }>;
  /** The durable roots the command sandbox mounts, each with the mount's current credentials. */
  roots: DriveRoot[];
  /** The text of `drives/README.md`; absent for a request without `drives`. */
  drivesReadme?: string;
  /**
   * Signs the session's own prefix for the harness's conversation file (`pi-sessions`), apart from
   * the session folder. Absent without a session or a run credential.
   */
  signTranscriptMount?: () => Promise<MountCredentials | null>;
  /** The harness environment the runner built (agent, session and skill dirs). */
  harnessEnv: Record<string, string>;
  /** The Agenta extension's settings. */
  extensionEnv: Record<string, string>;
  /** Model credentials by environment variable name. */
  modelEnvironment: Record<string, string>;
  /** A custom provider the run registered through models.json, and where its key is. */
  customProvider?: { providerId: string; keyEnv: string };
  /** Whether the run reaches its model through the Agenta LLM gateway. */
  throughGateway?: boolean;
  /** Who the command sandbox's running seconds are reported for; absent without a platform credential. */
  usage?: import("../../metering/sandbox-usage.ts").SandboxUsageContext;
}

export interface InRunnerHarnessStart {
  facts: InRunnerRunFacts;
  persist: InMemorySessionPersistDriver;
}

/**
 * A harness that runs inside this runner process instead of behind a sandbox-agent daemon. When
 * set, `acquireEnvironment` starts it in place of `SandboxAgent.start` and builds no provider.
 */
export interface InRunnerHarness {
  start(input: InRunnerHarnessStart): Promise<unknown>;
}

/**
 * What shared code calls on a harness that runs in this process (`plan.harnessInRunner`): the
 * environment's `sandbox` handle and its `session`.
 */
export interface InRunnerSandboxHandle {
  /** The start of a turn: the sandbox's view of the drive is refreshed before its next tool call. */
  startTurn(): void;
  /** Owner setup to run in the command sandbox before its first command. */
  onFirstCommand(setup: (exec: AgentToolsSetupExec, signal?: AbortSignal) => Promise<AgentToolsSetupResult>): void;
}

export interface InRunnerSessionHandle {
  /** Drop what the failed turn's agent did from the transcript, keeping the person's message; true when it did. */
  rollbackFailedTurn(): Promise<boolean>;
  /** False when the latest turn may be missing from the saved native transcript: not a resume point. */
  nativeHistorySaved(): boolean;
}

export interface SandboxAgentDeps extends BuildRunPlanDeps {
  startSandboxAgent?: typeof SandboxAgent.start;
  inRunnerHarness?: InRunnerHarness;
  startSandboxMeter?: typeof import("../../metering/sandbox-usage.ts").startSandboxMeter;
  createPersist?: () => InMemorySessionPersistDriver;
  createOtel?: typeof createSandboxAgentOtel;
  buildDaemonEnv?: typeof buildDaemonEnv;
  resolveDaemonBinary?: typeof resolveDaemonBinary;
  buildSandboxProvider?: typeof buildSandboxProvider;
  createDaytonaFetch?: typeof createDaytonaFetch;
  createAcpFetch?: typeof createAcpFetch;
  prepareWorkspace?: typeof prepareWorkspace;
  prepareDaytonaPiAssets?: typeof prepareDaytonaPiAssets;
  uploadToolMcpAssets?: typeof uploadToolMcpAssets;
  probeCapabilities?: typeof probeCapabilities;
  awaitCredentialSubstitution?: typeof awaitCredentialSubstitution;
  applyModel?: typeof applyModel;
  applyCodexMode?: typeof applyCodexMode;
  startToolRelay?: typeof startToolRelay;
  localRelayHost?: typeof localRelayHost;
  sandboxRelayHost?: typeof sandboxRelayHost;
  signSessionMountCredentials?: typeof signSessionMountCredentials;
  signAgentMountCredentials?: typeof signAgentMountCredentials;
  signMountCredentialsBySlug?: typeof signMountCredentialsBySlug;
  mountStorage?: typeof mountStorage;
  mountStorageRemote?: typeof mountStorageRemote;
  unmountStorage?: typeof unmountStorage;
  discoverTunnelEndpoint?: typeof discoverTunnelEndpoint;
  /** Per-harness transcript mounts (remote only; see mount.ts). */
  mountHarnessSessionDirs?: typeof mountHarnessSessionDirs;
  responderFactory?: (request: AgentRunRequest) => Responder;
  resolveRunLimits?: typeof resolveRunLimits;
  createRunLimits?: typeof createRunLimits;
  /** Session-continuity store override (tests inject their own; default is the process singleton). */
  sessionContinuityStore?: SessionContinuityStore;
  /** Durable read-back/append-forward of the continuity store (tests inject fakes). */
  hydrateHarnessSessionFromDurable?: typeof hydrateHarnessSessionFromDurable;
  appendSessionTurn?: typeof appendSessionTurn;
  /** Durable read of the sandbox pointer (the latest turn's sandbox_id), for the remote
   * reconnect ladder. The write side is folded into `appendSessionTurn`. */
  readStoredSandboxPointer?: typeof readStoredSandboxPointer;
  log?: Log;
}

/**
 * Race sentinel: a run-limits deadline (total/idle/TTFB/per-tool-call) tripped mid-turn. Distinct
 * from `PAUSED` so the prompt race can tell a human pause (keep the session) from a wedge deadline
 * (end the turn as an error, letting the caller's teardown reclaim the sandbox).
 */
export const RUN_LIMIT_TRIPPED = Symbol("run-limit-tripped");

/**
 * The per-turn sink the session-lifetime listeners demux into. `runTurn` swaps a fresh one in
 * at turn start (`env.currentTurn`) and the dispatch clears it at turn end. The `sandbox-agent`
 * listener registries are plain Sets — an event with no listener is dropped and a permission
 * request with no listener is CANCELLED — so the listeners stay attached for the session's whole
 * life and route into whichever turn is active, with no detach/attach window between turns.
 */
export interface CurrentTurn {
  run: ReturnType<typeof createSandboxAgentOtel>;
  pause: PendingApprovalPauseController;
  toolRelay?: {
    ready?: Promise<void>;
    stop: (opts?: { abortInFlight?: boolean }) => Promise<void>;
  };
  /** Route a session/update for the active turn (suppress + handleUpdate + pause re-sweep). */
  handleUpdate: (update: unknown) => void;
  /** Route a permission reverse-RPC for the active turn (built by attachPermissionResponder). */
  onPermissionRequest?: (req: unknown) => void;
  /** The turn handed its final usage to the tracer; a later cost reading no longer belongs to it. */
  usageSettled?: boolean;
}

/**
 * A permission gate that paused the turn and can be answered later on the SAME live session.
 * Recorded for Claude and Codex ACP permission gates, or a Pi ACP permission gate (Pi approval
 * parking: the gate rides the extension's `ctx.ui.confirm` onto the same ACP permission plane).
 * NOT recorded for a client-tool MCP pause, which cannot be answered across a turn boundary and
 * stays on the cold path. Existence of this record is what makes the dispatch park a paused
 * session in `awaiting_approval` instead of tearing it down.
 */
export interface ParkedApproval {
  /** Which gate paused; the dispatch resumes only a recognized type and treats others as cold. */
  gateType: ParkedApprovalGateType;
  /** The ACP permission-request id, answered later via `session.respondPermission`. */
  permissionId: string;
  /** The gated tool call's id — matched against the incoming approval envelope's toolCallId. */
  toolCallId: string;
  /** The gated tool name (logging + the durable interaction row); never its args, in logs. */
  toolName: string | undefined;
  /** The gated call's original args, used to seed the resume turn's trace/egress tool span. */
  args: unknown;
  /** The durable interaction row token, resolved on the answer via the onResolveInteraction hook. */
  interactionToken: string;
  /** The held original `prompt()` promise; the resume awaits it after `respondPermission`. */
  promptPromise?: Promise<unknown>;
}

/** Answer a parked ACP permission gate on the live session (the keep-alive resume input). */
export interface ResumeApprovalInput {
  permissionId: string;
  reply: "once" | "reject";
  toolCallId: string;
  toolName: string | undefined;
  args: unknown;
  interactionToken: string;
  promptPromise?: Promise<unknown>;
}

/**
 * An approved Pi call whose batched execution is still blocked by a sibling approval. The next
 * resume seeds this context into its tracer and execution-grant ledger before Pi can emit the
 * batch's real terminal frame.
 */
export interface ParkedApprovedExecution {
  toolCallId: string;
  toolName: string | undefined;
  args: unknown;
}

/** Per-turn options for `runTurn`. Absent (flag off / cold) means today's byte-identical path. */
export interface RunTurnOptions {
  /** The session credential lease; long turns may refresh the value between API calls. */
  credentialLease?: PlatformCredentialSource;
  /**
   * Durable approval decisions this session already holds, read and CLAIMED by the caller via
   * `TurnApprovalRows.claimAll`. Passed in rather than read here because that read is I/O and
   * `runTurn` must not suspend before its permission responder is attached.
   */
  seededDecisions?: readonly SeededDecision[];
  /**
   * The session's answered approval rows, read once for this turn before the warm or cold choice.
   * The engine wrapper claims them into `seededDecisions`. Absent, `runSandboxAgent` (a direct
   * caller such as the CLI) reads them itself, and the keepalive wrappers take none.
   */
  approvalRows?: TurnApprovalRows;
  /** A live continuation: send only the new user text instead of the full cold transcript. */
  continuation?: boolean;
  /**
   * The session was rehydrated via `session/load` (the patched `resumeSession`), so the harness
   * accepted the prior native session id. This is deliberately weaker than proof that prior turns
   * were replayed; `nativeHistoryVerified` supplies that proof. Distinct from `continuation`
   * because the two arrive through different acquire paths (live pool checkout vs a fresh cold
   * acquire that attempted to load an old session).
   */
  loaded?: boolean;
  /**
   * The native load produced observable prior-message events. `loaded` alone only proves the
   * adapter accepted the requested id; without this proof the reconstructed transcript remains
   * authoritative and must be replayed.
   */
  nativeHistoryVerified?: boolean;
  /**
   * Keep-alive approval park mode: on a parkable ACP permission gate the pause keeps the session
   * alive (no settle/abort/destroy) so a later resume can answer it. A non-parkable pause (Pi
   * relay, client tool) still tears down exactly as today, so this is safe to set on any eligible
   * keep-alive turn.
   */
  approvalParkMode?: boolean;
  /**
   * A live approval resume: answer the matching parked gates and carry the untouched gates into
   * the next park. All decisions share the one held prompt promise (there is one prompt per turn).
   */
  resume?: {
    decisions: ResumeApprovalInput[];
    carriedForward: ParkedApproval[];
  };
  /**
   * Settle the parked gate first, then send this request's fresh user tail as a normal prompt on
   * the same warm session. Unlike `resume`, this does not make the old prompt the request's turn:
   * its decision is context for the new prompt rather than the turn's terminal interaction.
   */
  settleApprovalsThenPrompt?: {
    decisions: ResumeApprovalInput[];
  };
}

/**
 * Send only the new user text (not the full cold transcript) when the harness already holds the
 * prior turns: a live continuation, or a `session/load` that emitted observable prior-message
 * events. `runTurn` calls this, so a test that pins it pins the shipped decision.
 */
export function sendLastMessageOnly(opts: RunTurnOptions): boolean {
  return Boolean(
    opts.continuation || (opts.loaded && opts.nativeHistoryVerified),
  );
}

/**
 * A session-scoped environment that can serve many turns. Everything expensive to build lives
 * here (sandbox, session, internal tool-MCP server, mounted cwd, relay/temp dirs); `destroy()`
 * is the one complete idempotent teardown the pool, the shutdown handler, and the cold path all
 * call. Per-turn state rides `currentTurn`, swapped in by `runTurn`.
 */
export interface SessionEnvironment {
  /**
   * What this environment ACTUALLY has installed.
   *
   * LIFECYCLE MIGRATION, STEP 2. The pool reads this instead of a fingerprint its caller supplies,
   * so a request can no longer stamp a configuration the environment never applied. Only
   * `commitApplied` advances it, and only after a lifecycle action succeeds. See
   * `applied-state.ts`.
   */
  readonly appliedState: AppliedEnvironmentState;
  /**
   * What the workspace write left behind, so a later in-place refresh knows what to DELETE.
   *
   * Undefined until a workspace is materialized. A refresh with no inventory refuses rather than
   * writing without deleting: a stale skill left readable is the failure that route exists to
   * prevent. See `environment/workspace-manager.ts`.
   */
  workspaceInventory?: import("../../environment/workspace-manager.ts").WorkspaceInventory;
  /**
   * Close and reopen this environment's harness session on the SAME sandbox.
   *
   * A CLOSURE built at acquire, exactly like `destroy`, because a reopen needs the persist
   * driver, the session-init payload and the local session key — all of which live in the acquire
   * scope and none of which belong on this interface individually.
   *
   * Undefined when the environment never opened a session. The caller then rebuilds.
   */
  reopenSession?: (opts: {
    transcriptReplayable: boolean;
  }) => Promise<
    import("../../environment/harness-session-lifecycle.ts").ReopenResult
  >;
  /**
   * How a rotated credential reaches this environment WITHOUT rebuilding it, or undefined.
   *
   * LIFECYCLE MIGRATION, STEP 8. This is the single source of truth for what a rotation costs on
   * this environment, and it is a property of the ENVIRONMENT rather than of the provider name on
   * the request. The difference is load-bearing: a Daytona run with credential hiding switched off
   * puts the values in the daemon environment as plain variables, so it holds no reference to
   * rotate and must rebuild — a table keyed by "daytona" would claim a live rotation it cannot
   * perform. Undefined means "no live credential route here", which is always a sound answer.
   */
  credentialDelivery?: import("../../providers/credential-delivery-port.ts").CredentialDeliveryPort;
  /** Record a lifecycle action that already succeeded. The only writer of `appliedState`. */
  commitApplied: (result: {
    configFingerprint: string;
    facets: FacetDigests;
    fieldDigests: Record<string, string>;
  }) => void;
  plan: RunPlan;
  logger: Log;
  deps: SandboxAgentDeps;
  /**
   * Set once this environment's sandbox is known to be gone, by the ACP transport that talks to
   * it. A remote provider answers for a deleted sandbox instead of refusing the socket, so this
   * report is often the only evidence of the death that arrives at all. `run-turn.ts` hands the
   * latch to the liveness probe, which is what ends the turn. See `sandbox-gone.ts`.
   */
  sandboxGone?: import("./sandbox-gone.ts").SandboxGoneLatch;
  sandbox: any;
  session: any;
  sessionId: string;
  model: string | undefined;
  /** True when `model` is another model than the run asked for (see `modelSubstituted`). */
  modelSubstituted?: boolean;
  capabilities: HarnessCapabilities;
  strictModel: boolean;
  toolCallIndex: ReturnType<typeof createToolCallCorrelationIndex>;
  /** The current turn's client-tool relay, read by the deferred ref baked into the MCP server. */
  clientToolRelayRef: { current?: ClientToolRelay };
  /** The current turn's executable-tool gate, read by the loopback MCP server. */
  executableToolGateRef: { current?: ExecutableToolGate };
  mcpAbort: AbortController;
  /**
   * The MCP servers that did not join this session, settled once at acquire.
   *
   * It lives on the ENVIRONMENT because the handshake happens at session creation and the
   * session outlives its cold turn: a pooled warm turn runs without those servers too, and the
   * person driving it never saw the acquire. `run-turn.ts` replays the list as a notice on every
   * turn so the answer to "why did nothing use my server" does not expire with the first one.
   * Empty (not undefined) when every configured server connected.
   */
  mcpHandshakeFailures: import("./mcp-handshake.ts").McpHandshakeFailure[];
  runAgentDir: string | undefined;
  /**
   * The per-run dir holding this run's Pi system-prompt files, on a local subscription run whose
   * agent dir is shared with every other session on the connection. Removed at teardown.
   * Undefined for every other run. See `preparePiPromptChannel`.
   */
  piPromptDir: string | undefined;
  /**
   * The local off-mount directory this run pointed CODEX_SQLITE_HOME at (Codex's SQLite state,
   * which cannot live on the geesefs cwd mount). Removed best-effort by `destroy`; the state is
   * disposable because native resume rides the `sessions/` rollout files on CODEX_HOME, not the
   * SQLite. Undefined when not a local managed Codex run.
   */
  codexSqliteHome: string | undefined;
  /**
   * Which hosted subscription login this session runs on, and which one the API has acknowledged.
   *
   * It lives on the ENVIRONMENT rather than in a module map so two sessions on one runner cannot
   * suppress each other's publication. Undefined for every run that carries no subscription.
   */
  subscriptionPublish?: import("./subscription-login/publisher.ts").SubscriptionPublishState;
  /**
   * The one operation that publishes this session's login, drained at teardown.
   *
   * IT BELONGS TO THE SESSION, NOT THE TURN. Owned by a turn it would stop between turns, through
   * a park, and from the last turn until eviction, and Pi persists a refreshed token around the
   * moment a turn ends.
   */
  subscriptionPublisher?: import("./subscription-login/publisher.ts").SubscriptionPublisher;
  /** Gives back this session's hold on its runner-host login folder (`subscription-login/retention.ts`). */
  releaseSubscriptionHome?: () => void;
  /**
   * Reports this environment's Daytona sandbox seconds to the wallet, from acquire until the
   * sandbox is parked or deleted, while one of its session's turns runs: warm time between turns
   * is not billed (`beginMeteredTurn`).
   */
  sandboxMeter?: import("../../metering/sandbox-usage.ts").SandboxMeter;
  mountCreds: MountCredentials | null;
  /** The run's configured drives, resolved once at acquire (`run-drives.ts`). */
  drives: RunDrive[];
  /** The mount's owning project id (keep-alive pool key FALLBACK scope, preferred is
   * `runContext.project.id`); undefined when there is no mount. */
  mountProjectId?: string;
  /** This run's resolved project scope (`projectScopeFor`: run-context preferred, mount
   * fallback) — the same scope `poolKeyFor` keys on. Undefined when neither source yields
   * one; a scoped `/kill` can then never claim this sandbox (see `destroyInFlightSandboxesForSession`). */
  projectScopeId?: string;
  /** This acquire resumed the harness's native session via `session/load` (not cold). */
  loadedFromContinuity: boolean;
  /** The load emitted at least one prior conversation event, proving native history is present. */
  nativeHistoryVerified: boolean;
  /** The native transcript path survives this environment's teardown and a later cold rebuild. */
  nativeHistoryDurable: boolean;
  /** A remote, session-owned run whose sandbox can be parked (warm) rather than deleted at end. */
  resumable: boolean;
  /**
   * When this sandbox's MODEL credential was delivered as a Daytona Secret (epoch millis), set
   * only on a fresh create. Undefined for a plaintext-env run, a reconnect, and every local run.
   *
   * Read by the 401 classifier: Daytona applies a new Secret's substitution rule asynchronously,
   * so a refusal shortly after delivery is the propagation race rather than a bad key. The
   * timestamp is what keeps that reading honest — a warm sandbox's turn an hour later gets the
   * ordinary auth advice, because by then the placeholder explanation is no longer available.
   */
  modelSecretDeliveredAt?: number;
  /** The conversation turn index this acquire's continuity record was read/written at. */
  continuityTurnIndex: number | undefined;
  // Mutable teardown/turn state shared across acquire, runTurn, and destroy.
  sessionDestroyRequested: boolean;
  mountedCwd: string | undefined;
  /**
   * Expiry (epoch millis) of the credentials actually installed in each running geesefs daemon,
   * recorded at successful mount time. Per mount, because a remount replaces one mount's
   * credentials and must not inherit the other's. The environment's lease is the minimum over the
   * entries; see `installedMountLease`.
   *
   * The Daytona harness session-dir mounts are deliberately excluded: they are signed after the
   * cwd mount with the same TTL, so their expiry is never the minimum.
   */
  installedMountExpiries: InstalledMountExpiries;
  /**
   * True from the end of the acquire's mounts until the first turn starts. That turn skips the
   * turn-start refresh of the drive views, because the mounts are seconds old. See
   * `refreshDriveViewsAtTurnStart`.
   */
  driveViewsFresh?: boolean;
  /**
   * This environment's daemon was started inside a PRIVATE mount namespace holding a bind of its
   * own drive only (see `session-mount-namespace.ts`). The runner's namespace and the daemon's
   * therefore disagree about what is mounted, which is what makes an in-place repair of a dead
   * geesefs mount invisible to the harness.
   */
  daemonMountNamespaceIsolated: boolean;
  /**
   * The daemon's view of its durable mount is dead and cannot be repaired from this process. The
   * only fix is a cold rebuild, which spawns a new daemon with a fresh namespace, so this marks
   * the environment for eviction rather than reuse.
   */
  daemonMountViewStale: boolean;
  durableCwdSafeToDelete: boolean;
  workspace: { cleanup: () => Promise<void> } | undefined;
  runtimeRemount: Promise<boolean> | undefined;
  closeToolMcp: (() => Promise<void>) | undefined;
  currentTurn?: CurrentTurn;
  /** Pi's native span spool for the original prompt; survives approval park/resume. */
  piTraceExport?: PiTraceTurnExport;
  /**
   * The unique ACP tool-call ids the LAST completed turn emitted (reset at each turn start).
   * The keep-alive dispatch folds them into the expected next-history fingerprint at park time,
   * so a tool-using turn still matches its own continuation (the FE keeps assistant tool parts).
   */
  lastTurnToolCallIds: string[];
  /**
   * Every parkable ACP permission gate the LAST turn paused on, keyed by the gated tool-call id
   * (reset at each turn start). This is the source of truth the warm resume iterates: a turn can
   * hold more than one gate (parallel gated tool calls), and each is answered by its own
   * `permissionId` on the live session. Empty when no parkable gate paused the turn.
   */
  parkedApprovals: Map<string, ParkedApproval>;
  /**
   * Frozen approval bytes and single-use authorization records for commits that reference
   * workspace files (`@ag.file`). Session-scoped so a parked approval survives to its live
   * resume and commits the exact bytes the human saw; the turn drops it whenever it did not
   * park, and a cold resume gets a new environment and therefore an empty store, which is what
   * forces a fresh gate rather than executing bytes nobody approved.
   */
  commitAuthorization?: import("./approved-content.ts").CommitAuthorizationState;
  /**
   * The FIRST parked gate this turn, a convenience for per-turn-uniform reads (logging, the
   * gate-type check, the shared history/credential validation). Undefined when the map is empty.
   * The multi-answer resume and the all-parkable park check read `parkedApprovals`, not this.
   */
  parkedApproval?: ParkedApproval;
  /**
   * The turn whose gates are parked, set when the dispatch parks the environment awaiting an
   * approval. A Stop compares its target turn with this, so a delayed Stop for an older turn
   * cannot end a newer parked approval.
   */
  parkedTurnId?: string;
  /**
   * Approved Pi calls settled with the non-retry unknown-result sentinel while a sibling gate was
   * parked. Consumed and re-seeded on the next live resume; empty outside that internal carry.
   */
  parkedApprovedExecutions?: Map<string, ParkedApprovedExecution>;
  /**
   * How many ACP permission gates resolved to pendingApproval THIS turn (reset at turn start).
   * Equals `parkedApprovals.size` when every gate carried a resumable tool-call id; a larger
   * count means a gate lacked an id and cannot be resumed live, so the dispatch stays cold.
   */
  approvalGateCount: number;
  /**
   * The last session-wide running cost total the harness reported (Claude Code's
   * `total_cost_usd`), so the next turn on this live session can report only its own share.
   */
  harnessCostReading?: number;
  /**
   * How many NON-parkable pauses happened this turn (a client-tool ACP gate or a browser-fulfilled
   * relay/MCP client tool), reset at turn start. Non-zero means the turn mixes an unanswerable
   * client-tool pause into the set, so the whole turn stays on the cold path (only cold can
   * multiplex a mixed set today).
   */
  nonParkablePauseCount: number;
  destroyed: boolean;
  /** Complete, idempotent teardown selected from the typed teardown reason. */
  destroy: (opts?: { reason?: TeardownReason }) => Promise<void>;
  /** End the active turn: clear the current-turn sink (called before a park). */
  clearTurn: () => void;
}

export type AcquireEnvironmentResult =
  | { ok: true; env: SessionEnvironment }
  | {
      ok: false;
      error: string;
      /**
       * The preflight proved this sandbox never got its Secret substitution wiring (the fault
       * is binary per sandbox and permanent — see credential-preflight.ts). The environment is
       * already destroyed; the acquire wrapper rebuilds a fresh sandbox on the SAME Secret,
       * which is the case Daytona support confirmed works. The Secret lease that makes the
       * rebuild possible never reaches this type: it is internal to the acquire loop, which
       * owns it for the whole run and releases it before returning. See `AcquireAttemptResult`.
       */
      stuckSubstitution?: boolean;
    };
