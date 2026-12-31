import { acpToolName } from "../../acp-tool-name.ts";
import { apiBase } from "../../apiBase.ts";
import {
  effectivePermission,
  permissionsFromRequest,
} from "../../permission-plan.ts";
import {
  currentUserTurn,
  resolvePromptText,
  spanTurnId,
  type AgentRunRequest,
  type AgentRunResult,
  type AgentUsage,
  type EmitEvent,
  type ToolCallbackContext,
} from "../../protocol.ts";
import { harnessKindOf } from "../../harness-kind.ts";
import { sandboxVisibleSecretValues, seedForRun } from "../../redaction.ts";
import {
  observeSubscription,
  thrownFields,
} from "../../subscription-events.ts";
import { startPlatformCredentialLease } from "../../sessions/auth.ts";
import { startToolCallbackRuntime } from "../../tools/run-credential.ts";
import {
  ApprovalResponder,
  ApprovedExecutionGrants,
  ConversationDecisions,
  approvalKeyDigest,
  extractClientToolOutputs,
  loggableToolName,
} from "../../responder.ts";
import {
  buildInteractionData,
  buildWorkflowReferenceList,
  createInteraction,
  decisionMapOf,
  resolveInteraction,
} from "../../sessions/interactions.ts";
import { toolSpecsByName } from "../../tools/public-spec.ts";
import { buildGateAnswerFetcher } from "../../tools/gate-answer.ts";
import {
  localRelayHost,
  sandboxRelayHost,
  startToolRelay,
  type RelayExecutionGuard,
} from "../../tools/relay.ts";
import {
  APPROVED_EXECUTION_RESULT_UNKNOWN,
  createSandboxAgentOtel,
  INTERRUPTED_BY_USER,
  TOOL_NOT_EXECUTED_PAUSED,
} from "../../tracing/otel.ts";
import { servedByCustomConnection } from "../../tracing/custom-connection.ts";
import {
  attachPermissionResponder,
  buildGateDescriptor,
} from "./acp-interactions.ts";
import {
  buildClientToolRelay,
  internalToolName,
  relayWritesPausedAnswer,
} from "./client-tools.ts";
import { buildExecutableToolGate } from "./executable-tools.ts";
import { buildAgentChangePreviewFetcher } from "../../tools/agent-change-preview.ts";
import { invalidateContinuity } from "./environment.ts";
import { createHarnessTracePort } from "./harness-trace-port.ts";
import {
  AttachmentTimeoutError,
  attachmentCapabilityGate,
  buildPromptBlocks,
  collectAttachmentRefs,
  collectLegacyInlineImages,
  attachmentRestoreTimeoutMs,
  inlineImageRef,
  withTimeout,
  materializeWorkingCopy,
  resolveCurrentTurnAttachments,
  restoreReferencedWorkingCopies,
  type AcpPromptBlock,
} from "./attachments.ts";
import { describeCodexSubscriptionAuthFault } from "./codex-assets.ts";
import { codexNoticeText, isCodexTurnFailure } from "./codex-frames.ts";
import { driveAppendix } from "./platform-guidance.ts";
import {
  agentMountAppendix,
  agentMountUnavailableAppendix,
} from "./agent-mount-guidance.ts";
import type { SandboxExec } from "./mount.ts";
import { linkRunDrive, linkRunDriveRemote } from "./run-drives.ts";
import { refreshDriveViewsAtTurnStart } from "./turn-start-refresh.ts";
import {
  recoverSubscriptionAuthFailure,
} from "./subscription-recovery.ts";
import {
  classifyRunError,
  conciseError,
  CREDENTIAL_RACE_REPORTS_PER_SESSION,
  type RunErrorCode,
  RUNNER_RESTARTING_MESSAGE,
  runLimitError,
  TURN_INDEX_TAKEN_CODE,
  TURN_INDEX_TAKEN_MESSAGE,
  TURN_TIME_LIMIT_CODE,
  withinCredentialPropagationWindow,
  withPublicCode,
  classifyGatewayPolicyDenial,
} from "./errors.ts";
import { noteExecutionSettled } from "../../sessions/execution-registry.ts";
import {
  isCooperativeCancelAbort,
  isRunnerShutdownAbort,
} from "../../sessions/stop-signal.ts";
import { cancelHarnessTurn } from "./cancel-turn.ts";
import {
  followsUnansweredUserTurn,
  SUPERSEDED_TURN_NOTE,
} from "./superseded-turn.ts";
import {
  reapLeakedExecChildren,
  reapResultHasCleanupMiss,
} from "./reap-exec.ts";
import { sandboxAgentServerPort } from "./provider.ts";
import { PAUSED, PendingApprovalPauseController } from "./pause.ts";
import {
  capturePiTranscriptCursor,
  findSwallowedPiError,
} from "./pi-error.ts";
import { buildGatewayToolGate } from "./gateway-gate.ts";
import { buildRelayExecutionGuard } from "./relay-guard.ts";
import {
  buildApprovedContentWiring,
  createCommitAuthorizationState,
} from "./approved-content.ts";
import {
  createRunLimits,
  resolveRunLimits,
  toolCallLimitMs,
  type RunLimitKind,
} from "./run-limits.ts";
import {
  httpLivenessProbe,
  resolveSandboxLivenessLimits,
  sandboxHealthUrl,
  startSandboxLivenessProbe,
} from "./sandbox-liveness.ts";
import {
  RUN_LIMIT_TRIPPED,
  sendLastMessageOnly,
  type CurrentTurn,
  type InRunnerSessionHandle,
  type ParkedApproval,
  type ParkedApprovedExecution,
  type RunTurnOptions,
  type SessionEnvironment,
} from "./runtime-contracts.ts";
import {
  resolveRunOtlpTarget,
  runCredential,
  mcpPermissionsFromRequest,
  shouldSuppressPausedToolCallUpdate,
  harnessToolCallBudgetMs,
} from "./runtime-policy.ts";
import {
  appendSessionTurn,
  SessionTurnIndexTaken,
} from "./session-continuity-durable.ts";
import { nextTurnIndex, sessionContinuityStore } from "./session-continuity.ts";
import {
  carriesGatewayRefusalMarker,
  personFacingGatewayRefusal,
  errorEventWithDetail,
  isUpstreamFailure,
  parseGatewayErrorDetail,
} from "../../gateway-error.ts";
import { mcpHandshakeFailureMessage } from "./mcp-handshake.ts";
import { reconstructHistoryIfNeeded } from "./reconstruct-history.ts";
import {
  ACCESS_DENIED_CODE,
  accessDeniedDetail,
  isAccessDeniedError,
} from "../../sessions/access-denied.ts";
import { carriesApprovalReplyOnly } from "./session-identity.ts";
import { buildTurnText, priorMessages } from "./transcript.ts";
import {
  awaitEndingPrompt,
  combinePromptResults,
  promptTokenDetail,
  resolveColdPauseUsageSettleMs,
  resolveRunUsage,
  turnCostFromRunningTotal,
} from "./usage.ts";

/**
 * Codex is the one harness that says anything at all when an MCP server fails to start: a
 * synthetic failed tool call titled `mcp__<server>__startup`. It is not a tool the model ran, so
 * it must not enter the transcript as one — but it IS the server's own verdict from inside the
 * sandbox, which the runner's acquire-time probe cannot see. Returns the server name so the frame
 * becomes a notice instead of being discarded.
 */
function codexMcpStartupFailure(
  harness: string,
  update: unknown,
): string | undefined {
  if (harness !== "codex" || !update || typeof update !== "object")
    return undefined;
  const frame = update as Record<string, unknown>;
  const id = frame.toolCallId;
  const title = frame.title;
  if (
    frame.sessionUpdate !== "tool_call" ||
    frame.kind !== "other" ||
    frame.status !== "failed" ||
    typeof id !== "string" ||
    !id.startsWith("mcp_startup.") ||
    typeof title !== "string" ||
    !title.startsWith("mcp__") ||
    !title.endsWith("__startup")
  ) {
    return undefined;
  }
  const serverName = title.slice("mcp__".length, -"__startup".length);
  return serverName || undefined;
}

/**
 * Run one turn against an acquired environment: start a fresh otel run, wire this turn's pause
 * controller / decisions / responder into `env.currentTurn`, restart the tool relay,
 * send the prompt, resolve usage, and finish + flush the trace. It does NOT tear down the
 * environment (the caller owns `env.destroy`). On a continuation the prompt is only the new user
 * text (`buildTurnText` does not run); on a cold turn it is `plan.prompt.turnText`,
 * exactly as before.
 */
export async function runTurn(
  env: SessionEnvironment,
  request: AgentRunRequest,
  emit?: EmitEvent,
  signal?: AbortSignal,
  opts: RunTurnOptions = {},
): Promise<AgentRunResult> {
  // INVARIANT: this function MUST REACH `attachPermissionResponder` WITHIN ONE MACROTASK TICK
  // of being invoked. The session-lifetime `onPermissionRequest` registered in
  // `acquireEnvironment` routes every gate into `env.currentTurn.onPermissionRequest`, which is
  // `undefined` until that call wires it. A gate that arrives before then takes the between-turns
  // branch in `session-events.ts` (`routePermissionRequestToActiveTurn`) and is answered
  // `reject` by policy — so a legitimate gate becomes a refusal the user never sees a card for.
  // It is a yield, not a timing race, so making awaited work faster does not shrink the
  // exposure. Do NOT add unconditional I/O anywhere above that call; hand pre-turn reads in
  // through `opts` instead (see `opts.seededDecisions`).
  const { plan, logger, deps } = env;
  const initialCredential =
    opts.credentialLease?.credential ?? (() => runCredential(request));
  const initialOtlpTarget = resolveRunOtlpTarget(request, initialCredential);
  // Session-owned turns receive the watchdog's lease through opts.credentialLease. A standalone
  // Agenta run owns the same reusable lease here so even a single 12-hour turn exports with a
  // current credential. External collector headers stay static and never enter this exchange.
  const platformCredentialLease =
    !opts.credentialLease && initialOtlpTarget.authorizationSource === "platform"
      ? startPlatformCredentialLease(apiBase(), runCredential(request))
      : undefined;
  const platformLease = opts.credentialLease ?? platformCredentialLease;
  const credential = platformLease?.credential ?? initialCredential;
  const otlpTarget = resolveRunOtlpTarget(request, credential);
  const sessionId = env.sessionId;
  const toolRunContext = env.sessionId
    ? { ...request.runContext, session: { id: env.sessionId } }
    : request.runContext;
  // Race marker for a user Stop (the control-plane `cancel`/`steer` command drops the alive lock, the
  // heartbeat aborts `signal`). Distinct from PAUSED/RUN_LIMIT_TRIPPED so the turn ends CLEANLY
  // (honest interrupted transcript, keep-warm) instead of falling through to the error catch.
  const CANCELLED = Symbol("cancelled");
  /**
   * Did the harness confirm it stopped? Set only on the cancelled path, and only when the ACP
   * cancel was sent AND the harness answered its open prompt inside the settle budget. It rides
   * out on the result because it is the one fact that decides park versus delete for a Stop.
   */
  let cancelSettled = false;
  const continuityStore = deps.sessionContinuityStore ?? sessionContinuityStore;
  /**
   * Should a credential refusal this turn be reported as a delivery race rather than a bad key?
   *
   * Two conditions, and it MUTATES the session's report counter, so it is called only from the
   * classifier's credential-refusal branch — never speculatively. The window says the race is
   * physically possible (a Daytona Secret delivered to this sandbox moments ago); the counter
   * says the explanation has not been spent on this conversation already.
   *
   * A run with no session id cannot be counted, so it always gets the honest copy. There is no
   * conversation to loop within, and the alternative — blaming a key that may be perfectly good —
   * is the failure this whole branch exists to remove.
   */
  const reportCredentialRace = (): boolean => {
    if (!withinCredentialPropagationWindow(env.modelSecretDeliveredAt)) {
      return false;
    }
    if (!sessionId) {
      logger(
        "[credential-race] credential_delivery_failed (no session id, uncounted): a Daytona " +
          "Secret for this run was delivered inside the propagation window",
      );
      return true;
    }
    const occurrence = continuityStore.noteCredentialRaceReport(sessionId);
    if (occurrence > CREDENTIAL_RACE_REPORTS_PER_SESSION) {
      logger(
        `[credential-race] NOT credential_delivery_failed (occurrence ${occurrence} > ` +
          `${CREDENTIAL_RACE_REPORTS_PER_SESSION} for this session): a second fresh sandbox ` +
          "refused the same way, so the key is the better explanation; falling through to the " +
          "model-authentication advice",
      );
      return false;
    }
    logger(
      `[credential-race] credential_delivery_failed (occurrence ${occurrence}/` +
        `${CREDENTIAL_RACE_REPORTS_PER_SESSION} for this session): the model credential was ` +
        "delivered as a Daytona Secret inside the propagation window, so this refusal is " +
        "delivery, not the user's key",
    );
    return true;
  };
  const turnStartedAt = new Date().toISOString();
  // `turn_index` is a true conversation-turn counter, not an acquire counter: it advances once per completed turn across every environment serving the session.
  // The shared store advances only on `record()` (paused turns record nothing), so park-and-resume consumes one index; compute it at turn start because a warm environment serves many turns.
  env.continuityTurnIndex = sessionId
    ? nextTurnIndex(sessionId, continuityStore)
    : undefined;
  // Reset the per-turn tool-call id record (the park folds the completed turn's ids into the
  // expected next-history fingerprint).
  env.lastTurnToolCallIds = [];
  // Reset the per-turn approval-park bookkeeping. A fresh turn starts with no parked gates; this
  // turn re-records them only if it pauses on parkable ACP permission gates. (The dispatch has
  // already captured any prior park into `opts.resume` before calling us.)
  const carriedApprovedExecutions = opts.resume
    ? [...(env.parkedApprovedExecutions?.values() ?? [])]
    : [];
  const parkedApprovedExecutions = new Map<string, ParkedApprovedExecution>();
  env.parkedApprovedExecutions = parkedApprovedExecutions;
  env.parkedApprovals.clear();
  env.parkedApproval = undefined;
  env.approvalGateCount = 0;
  // A fresh turn never inherits an approval. Only a resume may consume records minted before
  // the park; anything else starts empty, so no call can execute on the strength of an approval
  // raised for an earlier turn.
  if (!opts.resume && !opts.settleApprovalsThenPrompt)
    env.commitAuthorization = undefined;
  env.nonParkablePauseCount = 0;
  // Hoisted so the catch can flush a partial trace (mirroring the pre-split `otel?` handling —
  // a createOtel throw must still return `{ ok: false }`, not propagate raw) and the finally can
  // stop this turn's relay on EVERY exit path (a cleared sink must never orphan it).
  let otel: ReturnType<typeof createSandboxAgentOtel> | undefined;
  let activeTurn: CurrentTurn | undefined;
  // Set once this turn's ledger row is written: a failed turn the harness rolled back completes
  // its row like any other resume point.
  let turnLedgerForFailure:
    | { sessionId: string; turnIndex: number }
    | undefined;
  // Set once the harness answered the cancel a tripped time limit sent (`stopHarnessAfterLimit`).
  let limitStopSettled = false;
  /**
   * After a failed turn: keep the harness's native session when it can take the failed turn back
   * out of its transcript, otherwise drop the resume point (the next turn replays).
   *
   * Either way what the provider refused leaves the model's context: the replay keeps only the
   * person's message of a failed turn (`reconstructMessages`). Keeping them made one refusal
   * permanent, because every retry resent the content the provider refused. A rolled-back turn is a faithful resume point: the
   * transcript is exactly the completed turns before it, so it records the same pointer and
   * completes the same ledger row a finished turn does, and the next turn loads it natively.
   */
  const settleFailedTurnContinuity = async (): Promise<boolean> => {
    let rolledBack = false;
    const session = env.session as Partial<InRunnerSessionHandle> | undefined;
    // A time limit is no refusal: the turn's work is sound, and the person is told to continue it.
    // A harness that answered the limit's cancel holds a short but finished turn, as after a Stop,
    // so its transcript stays the resume point with that work in it.
    // An update that crossed the output limit while the cancel settled was never recorded, so that
    // turn is not a faithful resume point.
    const keepsWork =
      limitStopSettled && !outputLimitReason && session?.nativeHistorySaved?.() !== false;
    // Only a harness in this runner can roll its own transcript back.
    if (!keepsWork && session?.rollbackFailedTurn) {
      try {
        rolledBack = await session.rollbackFailedTurn();
      } catch (err) {
        logger(
          `[continuity] failed-turn rollback failed: ${conciseError(err, plan.harness)}`,
        );
      }
    }
    const agentSessionId = env.session?.agentSessionId as string | undefined;
    if (
      !(rolledBack || keepsWork) ||
      !sessionId ||
      !agentSessionId ||
      env.continuityTurnIndex === undefined
    ) {
      invalidateContinuity(sessionId, plan.harness, deps);
      // The row is on the ledger, so the index is spent even though the turn is no resume point.
      if (turnLedgerForFailure)
        continuityStore.restoreLatestTurn(
          turnLedgerForFailure.sessionId,
          turnLedgerForFailure.turnIndex,
        );
      return false;
    }
    continuityStore.record(
      sessionId,
      plan.harness,
      agentSessionId,
      env.continuityTurnIndex,
    );
    const completeTurn = (deps.appendSessionTurn ?? appendSessionTurn).complete;
    if (turnLedgerForFailure && completeTurn) {
      await completeTurn(
        turnLedgerForFailure.sessionId,
        turnLedgerForFailure.turnIndex,
        { agentSessionId, endTime: new Date().toISOString() },
        { authorization: credential(), log: logger },
      ).catch(() => {});
    }
    return true;
  };
  /**
   * Ask the subscription recovery what to do about a failure, or undefined when this run carries
   * no subscription and when the failure is not about the login.
   *
   * Two call sites reach it, and BOTH are load-bearing. Pi does not throw a provider refusal: it
   * records the refusal in its own transcript and ends the turn cleanly, so the ordinary path is
   * the swallowed-error branch below and the `catch` is the exception. With the swallowed branch
   * unwired, a dead sign-in surfaces as an HTTP 500 carrying Pi's internal sentence.
   *
   * IT NEVER REJECTS. The recovery reads and writes the login file, on Daytona through the
   * sandbox's file API, and a sandbox that died mid-turn makes that throw. Both call sites run
   * where a rejection would escape before the trace is flushed — one of them from inside the
   * `catch` itself, which would replace the run's real error with a filesystem one. A recovery
   * that cannot complete is simply no recovery: the turn keeps the classification it already had.
   */
  const subscriptionRecovery = async (
    err: unknown,
  ): Promise<
    Awaited<ReturnType<typeof recoverSubscriptionAuthFailure>> | undefined
  > => {
    const subscription = plan.credentials.subscription;
    const home = plan.credentials.subscriptionHome;
    if (!subscription || !home || !env.subscriptionPublish) return undefined;
    return recoverSubscriptionAuthFailure({
      err,
      subscription,
      state: env.subscriptionPublish,
      home,
      isDaytona: plan.isDaytona,
      sandbox: env.sandbox as never,
      api: {
        apiBase: apiBase(),
        authorization: credential(),
        log: logger,
      },
      // A recovered login is published by the session's one publisher, never by a second path.
      ...(env.subscriptionPublisher
        ? { publish: env.subscriptionPublisher.reconcile }
        : {}),
      log: logger,
    }).catch((thrown) => {
      observeSubscription(logger, "subscription.recovery", {
        connection: subscription.id,
        decision: "recover",
        verdict: "threw",
        ...thrownFields(thrown),
      });
      return undefined;
    });
  };
  const harnessTrace = createHarnessTracePort({
    env,
    request: () => request,
    target: otlpTarget,
    resume: !!opts.resume,
    nextPromptFollows: !!opts.settleApprovalsThenPrompt,
  });
  // Time-based run deadlines (total/idle/TTFB/per-tool-call) for THIS turn: an idle/wedged harness
  // has no deadline anywhere, so a silent or hung turn would hold its sandbox forever. Tripping a
  // limit resolves the prompt race with `RUN_LIMIT_TRIPPED`, which ends the turn as an error so the
  // caller's teardown (`runSandboxAgent`'s `finally`, or the keep-alive dispatch's evict-on-failure)
  // reclaims the sandbox exactly as any other error does. Disposed in the `finally` on every path.
  // A human pause retires the deadlines (`notePaused`): a HITL wait is legitimate, not a wedge.
  const resolvedRunLimits = (deps.resolveRunLimits ?? resolveRunLimits)(logger);
  const runLimits = (deps.createRunLimits ?? createRunLimits)(
    resolvedRunLimits,
    { log: logger },
  );
  let runLimitTrip: (() => void) | undefined;
  let runLimitReason: string | undefined;
  // A tripped run limit ends the turn with a line written for the person in the chat; the plan's
  // turn limit uses the platform's own line.
  let runLimitPublicError: Error | undefined;
  let outputLimitReason: string | undefined;
  // Which limit fired, when it was one of the run limits. Left undefined by the sandbox-liveness
  // probe below, which shares this trip path but is not a run limit: a dead sandbox is a real
  // failure of the machine, not a turn that never started, so it must not read as re-promptable.
  let runLimitKind: RunLimitKind | undefined;
  const runLimitTripped = new Promise<void>((resolve) => {
    runLimitTrip = resolve;
  });
  /**
   * After a time limit trips mid-turn, stop the harness the way a Stop does (`cancel-turn.ts`)
   * before the failure path destroys its session. A harness that answers has saved a finished
   * turn, which `settleFailedTurnContinuity` keeps as the resume point, so a "continue" picks the
   * work up natively. One that does not answer is handled as before. The first-response limit is
   * left out: that turn did nothing, and the dispatch retries it.
   */
  const stopHarnessAfterLimit = async (promptPromise: Promise<unknown>): Promise<void> => {
    const cancel = await cancelHarnessTurn({
      sandbox: env.sandbox,
      sessionId: env.session?.id,
      promptPromise,
      log: logger,
    });
    // Only a prompt that answered the cancel as cancelled ended on the limit. One that ended on
    // its own in that window, with an error above all, may hold content a provider refused, so
    // the failed-turn rule applies to it.
    const endedAs = cancel.settled
      ? await promptPromise.then(
          (value) => (value as { stopReason?: unknown } | undefined)?.stopReason,
          () => undefined,
        )
      : undefined;
    limitStopSettled = endedAs === "cancelled";
  };
  /** Do `work`, or throw once a Stop or a run limit ends the turn before it starts or settles. */
  const withinTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    if (signal?.aborted || runLimitReason) throw new Error("the turn ended first");
    let onAbort: (() => void) | undefined;
    const turnEnded = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error("the turn ended first"));
      signal?.addEventListener("abort", onAbort, { once: true });
      void runLimitTripped.then(onAbort);
    });
    try {
      return await Promise.race([work(), turnEnded]);
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  };
  runLimits.onTrip((reason, kind, limitMs) => {
    runLimitReason = reason;
    runLimitKind = kind;
    if (kind === "total" && resolvedRunLimits.turnLimitMessage) {
      runLimitPublicError = withPublicCode(
        new Error(resolvedRunLimits.turnLimitMessage),
        TURN_TIME_LIMIT_CODE,
      );
    } else {
      // The log keeps `reason`; the person reads which limit ended the turn.
      runLimitPublicError = runLimitError(kind, limitMs);
    }
    runLimitTrip?.();
  });

  // The run limits above cannot see a sandbox that DIED under the turn: the ACP prompt they
  // race against never settles once the peer is gone, and `notePaused()` retires them entirely
  // while a turn waits for a human. So probe the sandbox's own HTTP surface, independently of
  // the wedged ACP channel, and end the turn through the same trip path any other limit uses.
  // See `sandbox-liveness.ts` and issue #6418.
  // A remote sandbox does not refuse the socket when it dies: its provider's proxy answers for it
  // with "sandbox <id> not found" indefinitely, which the poll reads as alive. So the turn's own
  // ACP transport reports that answer on `env.sandboxGone`, and the probe ends the turn on it at
  // once. That path needs no health URL, so it is wired even when the poll is disabled.
  const sandboxHealth = sandboxHealthUrl(env.sandbox);
  const sandboxLiveness = startSandboxLivenessProbe({
    ...(sandboxHealth ? { probe: httpLivenessProbe(sandboxHealth) } : {}),
    goneSignal: env.sandboxGone,
    limits: resolveSandboxLivenessLimits(logger),
    onGone: (reason: string) => {
      runLimitReason = reason;
      runLimitTrip?.();
    },
    log: logger,
  });
  if (!sandboxHealth) {
    logger(
      "[sandbox-liveness] no health URL on this sandbox; polling disabled " +
        "(the transport's own sandbox-gone report still ends the turn)",
    );
  }

  // Built per turn, never kept on the pooled environment, so a warm turn reads its own credential.
  let toolCallback: ReturnType<typeof startToolCallbackRuntime>;
  try {
    toolCallback = startToolCallbackRuntime(
      request.toolCallback as ToolCallbackContext | undefined,
      platformLease,
      logger,
    );
  } catch (err) {
    // The `finally` below is not reached yet, so stop the standalone lease here.
    platformCredentialLease?.release();
    throw err;
  }

  // Declared outside the `try` so the failure path can see it: an approval reply is never
  // re-prompted after a stall (see `stalledBeforeFirstResponse` below).
  let approvalReplyOnly = false;
  try {
    // Server-side history reconstruction rebuilds prior turns from the durable record log.
    // The server already persisted this turn, so reconstruction filters its turn id.
    // Reassign `request` so every downstream reader sees the same reconstructed history.
    // An out-of-band approval reply carries no user text of its own, so this must be decided from
    // the INBOUND request: reconstruction prepends the original user turn, after which
    // `resolvePromptText` would hand back that stale command and the model would restart the task.
    approvalReplyOnly = carriesApprovalReplyOnly(request);
    const inboundRequest = request;
    // On a LIVE approval resume the rebuilt history is never sent to the harness: the resume
    // continues the ORIGINAL prompt promise (`opts.resume` below), so `turnText` is discarded and
    // the harness already holds the conversation. Reconstruction there only enriches the trace and
    // the responder's view, so a failed records fetch must NOT fail the turn: `{ok:false}` makes
    // the dispatch evict the live session and retry cold, where reconstruction throws again — one
    // 500 from the records endpoint would lose the human's approval AND the parked session. Keep
    // the inbound request and continue. A cold turn still fails loudly, where it matters.
    let reconstructed: AgentRunRequest | null = null;
    let historicalWorkingCopiesRestored = false;
    let historicalAttachmentsPresent = false;
    const restoreHistoricalWorkingCopies = async (
      messages: NonNullable<AgentRunRequest["messages"]>,
    ) => {
      historicalWorkingCopiesRestored = true;
      historicalAttachmentsPresent ||= messages.some(
        (message) => collectAttachmentRefs(message).length > 0,
      );
      return restoreReferencedWorkingCopies(
        env.sandbox,
        plan,
        messages,
        sessionId,
        credential,
        { log: logger },
      );
    };
    try {
      reconstructed = await reconstructHistoryIfNeeded(
        request,
        sessionId,
        credential,
        logger,
        !opts.continuation && !opts.resume
          ? { restore: restoreHistoricalWorkingCopies }
          : undefined,
      );
    } catch (err) {
      // A caller who lost access cannot continue a live resume either.
      if (!opts.resume || isAccessDeniedError(err)) throw err;
      const detail = err instanceof Error ? err.message : String(err);
      logger(
        `[reconstruct] live resume: keeping the inbound history (${detail})`,
      );
    }
    if (reconstructed) request = reconstructed;

    if (
      !opts.continuation &&
      !opts.resume &&
      !historicalWorkingCopiesRestored
    ) {
      const messages = request.messages ?? [];
      const current = currentUserTurn(request);
      const historical = current.message ? messages.slice(0, -1) : messages;
      const restored = await restoreHistoricalWorkingCopies(historical);
      request = {
        ...request,
        messages: current.message ? [...restored, current.message] : restored,
      };
    }

    const promptText = approvalReplyOnly
      ? resolvePromptText(request)
      : currentUserTurn(request).text;
    // Cold: replay the full transcript. Continuation or loaded: send only new text. When history
    // was rebuilt from records, recompute the transcript from it — the prebuilt
    // plan.prompt.turnText predates the reconstruction. An approval reply has no new text
    // either way, so it sends the approval-resume frame `buildTurnText` renders (the
    // harness already holds the prior turns when the session was loaded natively;
    // otherwise the rebuilt transcript comes with it).
    const turnText = sendLastMessageOnly(opts)
      ? approvalReplyOnly
        ? buildTurnText(inboundRequest, logger)
        : promptText
      : reconstructed || historicalAttachmentsPresent
        ? buildTurnText(request, logger)
        : plan.prompt.turnText;

    const runRedactor = seedForRun(request, sandboxVisibleSecretValues(env));
    const run = (deps.createOtel ?? createSandboxAgentOtel)({
      harness: plan.harness,
      model: env.model,
      modelSubstituted: env.modelSubstituted === true,
      customConnection: servedByCustomConnection(request.modelConnection),
      skills: plan.workspace.skillDirs.map((s) => s.name),
      skillsDropped: plan.workspace.skillsDropped,
      traceparent: request.context?.propagation?.traceparent,
      baggage: request.context?.propagation?.baggage,
      // On an approval resume the spans carry the session turn, not the new execution.
      sessionTurnId: spanTurnId(request),
      endpoint: otlpTarget.endpoint,
      // The session keepalive owns this getter and refreshes its value while a long turn runs.
      // Resolve it only when the trace batch leaves the runner, not when the turn starts.
      authorization: otlpTarget.authorization,
      captureContent: request.telemetry?.capture?.content?.enabled,
      // Seed from the request's typed model/MCP credential material (`requestSecretValues` —
      // on a Daytona Secrets run the opaque values left the plaintext env for the secret plan
      // but still transit runner memory) plus the mount's STS pair — none of which lives in the
      // sidecar's process env.
      redactor: runRedactor,
      emitSpans: harnessTrace.runnerEmitsSpans,
      emit,
      // Every recorded event is a progress signal for the idle/TTFB deadlines (message/thought
      // deltas, tool calls and results, usage, ...) — the one seam every harness's output flows
      // through. It fires with or without a live `emit`, so a non-streaming turn that is
      // answering is never cut (or re-prompted) as a stall. Per-tool-call timers are driven
      // separately from `handleUpdate` below.
      onProgress: () => runLimits.noteProgress(),
      onOutputLimit: (reason) => {
        outputLimitReason = reason;
        runLimitReason = reason;
        runLimitTrip?.();
      },
    });
    otel = run;

    run.start({
      prompt: promptText,
      sessionId,
      messages: [
        ...priorMessages(request),
        { role: "user", content: promptText },
      ],
    });
    await harnessTrace.start(run, runRedactor);
    const resultTraceId = harnessTrace.traceId(run);

    // Servers already reported this turn, so the harness's own startup complaint (Codex, below)
    // does not double the notice the acquire probe already emitted for the same server.
    const reportedMcpFailures = new Set<string>();
    // Replay the acquire's handshake outcome onto EVERY turn, not just the cold one that probed.
    // A pooled session keeps running without the server that failed, and the person driving turn
    // three has no other way to learn that. See `SessionEnvironment.mcpHandshakeFailures`.
    for (const failure of env.mcpHandshakeFailures ?? []) {
      reportedMcpFailures.add(failure.serverName);
      run.emitEvent({ type: "mcp_server_failed", ...failure });
    }

    let promptBlocks: AcpPromptBlock[] = [{ type: "text", text: turnText }];
    let stoppedInImageWrite = false;
    if (!opts.resume) {
      const current = currentUserTurn(request);
      const refs = collectAttachmentRefs(current.message);
      const resolved =
        refs.length > 0
          ? await resolveCurrentTurnAttachments({
              message: current.message,
              sessionId,
              auth: credential,
              sandbox: env.sandbox,
              plan,
              capabilities: env.capabilities,
              modelCapabilities: request.modelCapabilities,
              provider: request.modelConnection?.provider,
              emit: (event) => run.emitEvent(event),
            })
          : [];
      const legacyImages = collectLegacyInlineImages(current.message);
      const nativeLegacyImages = [];
      // Storage that let one write time out is not tried again this turn, so several images cost one
      // timeout, not one each.
      let imageWriteTimedOut = false;
      for (const image of legacyImages) {
        const bytes = Buffer.from(image.data, "base64");
        const gate = attachmentCapabilityGate({
          acpAgent: plan.acpAgent,
          provider: request.modelConnection?.provider,
          capabilities: env.capabilities,
          // Legacy inline images predate the catalog, so a caller that declares nothing keeps
          // the historical image-capable assumption; a caller that declares modalities is
          // authoritative and its answer decides. Codex is excluded because its bridge rejects
          // the whole prompt rather than degrading.
          modelCapabilities:
            plan.acpAgent === "codex"
              ? request.modelCapabilities
              : (request.modelCapabilities ?? { inputModalities: ["image"] }),
          mediaType: image.mimeType,
          byteLength: bytes.byteLength,
        });
        const usable = bytes.byteLength > 0;
        let failure: string | undefined;
        if (usable && gate.outcome === "native") {
          nativeLegacyImages.push(image);
        } else {
          // Same fallback as an uploaded attachment: put the file in the workspace and name it in
          // the prompt, so the model can still read it.
          const ref = inlineImageRef(image.mimeType, bytes);
          try {
            if (!usable) throw new Error("no image data");
            if (imageWriteTimedOut) {
              throw new Error("an earlier image write timed out");
            }
            await withinTurn(() =>
              withTimeout(
                materializeWorkingCopy(env.sandbox, plan, ref, bytes),
                attachmentRestoreTimeoutMs(),
              ),
            );
            resolved.push({ ref, gate, inline: true });
          } catch (error) {
            failure = usable ? "materialize_failed" : "no_image_data";
            imageWriteTimedOut ||= error instanceof AttachmentTimeoutError;
            resolved.push({
              ref,
              gate: { ...gate, outcome: "failed", reasonCode: "materialize_failed" },
              inline: true,
            });
            logger(
              `[attachments] legacy inline image workspace copy FAILED: ${String(
                error instanceof Error ? error.message : error,
              ).slice(0, 120)}`,
            );
          }
          // A tripped limit ends the turn here, as it does while the prompt runs. A Stop goes on to
          // the prompt race below, which ends the turn as cancelled without sending the prompt.
          if (runLimitReason) {
            throw runLimitPublicError ?? new Error(runLimitReason);
          }
          if (signal?.aborted) {
            stoppedInImageWrite = true;
            break;
          }
        }
        logger(
          `[attachments] legacy inline image delivery=${
            failure
              ? "failed"
              : gate.outcome === "native"
                ? "native"
                : "degraded"
          } reason=${failure ?? gate.reasonCode}`,
        );
      }
      promptBlocks = buildPromptBlocks(
        turnText,
        resolved,
        nativeLegacyImages,
        current.text,
      );
      if (promptBlocks.length === 0) {
        promptBlocks = [
          {
            type: "text",
            text: "[inline image could not be delivered to this harness]",
          },
        ];
      }
    }

    // Add current context after cold-history replay / warm-tail selection and attachments.
    // Keep it out of request.messages and persisted user input so replay cannot duplicate it.
    if (
      request.turnContext !== undefined &&
      typeof request.turnContext !== "string"
    ) {
      throw new Error("turnContext must be a string when provided.");
    }
    // A message that follows an unanswered one (a steer or Stop before the model replied) gets a
    // note saying it replaces the earlier request. See `superseded-turn.ts`. A slash command is
    // left alone: Claude ACP only treats a prompt as a local command when it leads the prompt.
    if (
      !opts.resume &&
      !approvalReplyOnly &&
      plan.acpAgent === "claude" &&
      !promptText.trimStart().startsWith("/") &&
      followsUnansweredUserTurn(request.messages)
    ) {
      promptBlocks.unshift({ type: "text", text: SUPERSEDED_TURN_NOTE });
    }
    const turnContext = request.turnContext?.trim();
    if (turnContext) {
      // The blank line is load-bearing: pi-acp joins text blocks with nothing between them, so
      // without it the facts' last sentence and the user's first word become one line
      // ("...first turn of the session.hi").
      promptBlocks.unshift({ type: "text", text: `${turnContext}\n\n` });
    }

    const sessionTurnClient = deps.appendSessionTurn ?? appendSessionTurn;
    // Keep only the ledger identity. Long turns rotate the platform credential, so every
    // append/completion must resolve the live lease instead of saving a start-of-turn token.
    const turnLedgerContext =
      sessionId &&
      env.continuityTurnIndex !== undefined &&
      credential() &&
      request.streamId
        ? {
            sessionId,
            turnIndex: env.continuityTurnIndex,
            streamId: request.streamId,
          }
        : undefined;
    if (turnLedgerContext) {
      const workflowRefs = buildWorkflowReferenceList(
        request.runContext?.workflow,
      );
      // An approval resume appends its paused turn's index again, and that 409 is expected. On a
      // fresh prompt it means another runner already ran this turn, so this runner's view of the
      // conversation is stale: end the turn here, before the prompt is sent.
      const resumesPausedTurn =
        !!opts.resume || !!opts.settleApprovalsThenPrompt || approvalReplyOnly;
      // Row existence proves only that a turn started. Native continuation is trustworthy only
      // after `end_time` is set.
      const appended = await sessionTurnClient(
        turnLedgerContext.sessionId,
        plan.harness,
        turnLedgerContext.turnIndex,
        {
          streamId: turnLedgerContext.streamId,
          turnId: request.turnId,
          agentSessionId: env.session?.agentSessionId,
          sandboxId: env.sandbox?.sandboxId,
          references: workflowRefs,
          traceId: resultTraceId ?? request.runContext?.trace?.trace_id,
          spanId: request.runContext?.trace?.span_id,
          startTime: turnStartedAt,
        },
        { authorization: credential(), log: logger, signal },
      ).catch((err: unknown) => {
        if (!(err instanceof SessionTurnIndexTaken) || resumesPausedTurn)
          return;
        logger(
          `[continuity] ERROR turn index ${err.turnIndex} of session=${err.sessionId} was ` +
            "already written by another runner; ending this turn before the prompt",
        );
        throw withPublicCode(
          new Error(TURN_INDEX_TAKEN_MESSAGE),
          TURN_INDEX_TAKEN_CODE,
        );
      });
      turnLedgerForFailure = turnLedgerContext;
      // Only once this turn's row is written: until then a closed stalled row would be the latest.
      const completeTurn = sessionTurnClient.complete;
      for (const stalled of appended
        ? continuityStore.takeStalledTurns(turnLedgerContext.sessionId)
        : []) {
        void completeTurn?.(
          turnLedgerContext.sessionId,
          stalled.turnIndex,
          { endTime: stalled.endTime },
          { authorization: credential(), log: logger },
        ).catch(() => {});
      }
    }

    // A cold pause sends the harness a cancel (`destroySession`). Claude and Codex answer the open
    // prompt with the usage of the work before the pause; the turn waits briefly for that answer
    // and, while it waits, lets only usage updates through (see `handleUpdate`).
    let coldPauseCancelSent = false;
    let coldPauseSettling = false;
    // The last message codex-acp itself wrote: the reason, when the turn then fails.
    let codexNotice: string | undefined;
    const pause = new PendingApprovalPauseController(() => {
      // Do NOT force-settle open tool calls here, at first pause. With concurrent approvals a
      // second gated call may still be in flight (its permission request lands a tick after the
      // first gate pauses the turn), and settling it here would orphan a call that is about to
      // emit its own approval card. The orphan settle is deferred to the post-drain sweep below
      // (which runs on every paused turn, after `waitForEventDrain` lets every pending gate mark
      // its call paused) plus the in-band re-sweep in `handleUpdate` for a sibling announced after
      // the pause. Both exclude paused gates and allowed executions, so each keeps its own
      // terminal outcome while only a genuine orphan settles.
      // Park mode: at least one parkable permission gate (Claude ACP or Pi ACP) recorded into
      // `env.parkedApprovals` BEFORE firing this pause (the onUserApprovalGate hook runs as each
      // gate resolves). Keep the live session — the gated tools run on the resume — so skip ONLY
      // the mcpAbort and the destroySession. The teardown is not lost: the dispatch either parks
      // the session or, if it decides not to (mixed non-parkable set, pool full), calls
      // `env.destroy()` which runs them. A pause with no parkable gate (keep-alive off, client
      // tool only) records nothing, so it still tears down here exactly as today.
      if (opts.approvalParkMode && env.parkedApprovals.size > 0) return;
      // Abort any in-flight loopback `tools/call` (a paused Claude client tool) BEFORE the
      // session teardown, so its handler cannot write a result after the turn ends.
      env.mcpAbort.abort();
      env.sessionDestroyRequested = true;
      coldPauseCancelSent = true;
      return env.sandbox.destroySession?.(env.session.id);
    });
    if (opts.resume?.carriedForward.length) {
      for (const gate of opts.resume.carriedForward) {
        env.parkedApprovals.set(gate.toolCallId, gate);
        env.parkedApproval ??= gate;
        pause.markPausedToolCall(gate.toolCallId);
      }
      env.approvalGateCount = env.parkedApprovals.size;
    }
    // A human pause resolves this signal exactly once, the moment the turn parks for input — the one
    // place every pause path converges, so the one place to retire the run-limits deadlines for good.
    void pause.signal.then(() => runLimits.notePaused());

    const openToolCallIds = (): string[] => run.openToolCallIds?.() ?? [];
    // The SAME name->spec index the relay execute loop hands to the relay execution guard, so
    // the approval card and the guard cannot disagree about a tool's permission/readOnly.
    const specsByName = toolSpecsByName(plan.tools.toolSpecs);
    // The limit one tool call gets: a runner tool whose spec has its own budget (a reference
    // tool) may run that long, every other call keeps the run's tool-call limit.
    // An exact spec name comes first: Pi emits its custom tools under their own name, which may
    // itself start with `mcp__`.
    const toolBudgetMs = (toolName: string | undefined): number | undefined => {
      if (!toolName) return undefined;
      const name = specsByName.has(toolName) ? toolName : internalToolName(toolName);
      return name ? specsByName.get(name)?.timeoutMs : undefined;
    };
    // How long to wait for an approved call to close: the same bound the watchdog uses (the
    // call's limit plus the grace), so a result that lands inside the grace is not lost.
    const callClosureWaitMs = (toolName: string | undefined): number =>
      toolCallLimitMs(resolvedRunLimits.toolCallMs, toolBudgetMs(toolName)) +
      (resolvedRunLimits.toolCallGraceMs ?? 0);
    const approvedExecutionSeeds = new Map<string, ParkedApprovedExecution>(
      carriedApprovedExecutions.map((seed) => [seed.toolCallId, seed]),
    );
    const bufferedPausedCompletedFrames = new Map<string, unknown>();
    const toolCallClosureWaiters = new Map<string, Set<() => void>>();
    const notifyToolCallClosed = (toolCallId: string): void => {
      if (openToolCallIds().includes(toolCallId)) return;
      const waiters = toolCallClosureWaiters.get(toolCallId);
      if (!waiters) return;
      toolCallClosureWaiters.delete(toolCallId);
      for (const waiter of waiters) waiter();
    };
    const waitForToolCallClosure = (
      toolCallId: string,
      timeoutMs: number,
    ): Promise<boolean> => {
      if (!openToolCallIds().includes(toolCallId)) {
        return Promise.resolve(true);
      }
      // A shutdown has a release budget, and this wait can last a whole tool-call bound. Stop
      // waiting when the shutdown cancels the turn, so the cancelled-turn cleanup below cancels
      // the harness and ends the turn with the restart error inside that budget. A user Stop keeps
      // its old behavior.
      if (isRunnerShutdownAbort(signal)) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        let timeout: NodeJS.Timeout | undefined;
        let finished = false;
        const onAbort = (): void => {
          if (isRunnerShutdownAbort(signal)) finish(false);
        };
        const finish = (closed: boolean): void => {
          if (finished) return;
          finished = true;
          if (timeout) clearTimeout(timeout);
          signal?.removeEventListener("abort", onAbort);
          const waiters = toolCallClosureWaiters.get(toolCallId);
          waiters?.delete(onClosed);
          if (waiters?.size === 0) toolCallClosureWaiters.delete(toolCallId);
          resolve(closed);
        };
        const onClosed = (): void => finish(true);
        const waiters = toolCallClosureWaiters.get(toolCallId) ?? new Set();
        waiters.add(onClosed);
        toolCallClosureWaiters.set(toolCallId, waiters);
        void runLimitTripped.then(() => finish(false));
        signal?.addEventListener("abort", onAbort, { once: true });
        timeout = setTimeout(() => finish(false), timeoutMs);
      });
    };

    // Publish this turn's sink so the session-lifetime listeners route into it. handleUpdate
    // reproduces the old per-event routing (suppress paused frames, handleUpdate, pause re-sweep).
    const turn: CurrentTurn = {
      run,
      pause,
      toolRelay: undefined,
      handleUpdate: (update) => {
        // One admission before any tool index, timer, argument seed or paused-frame retention.
        // The tracer later consumes this admitted update without counting it a second time.
        if (run.admitUpdate?.(update) === false) return;
        env.toolCallIndex.record(update);
        // The turn is over and waits only for the cancelled prompt's usage. Anything else the
        // harness sends now is a teardown artifact (Codex writes "*Conversation interrupted*").
        if (
          coldPauseSettling &&
          (update as { sessionUpdate?: unknown })?.sessionUpdate !==
            "usage_update"
        ) {
          return;
        }
        if (plan.acpAgent === "codex") codexNotice = codexNoticeText(update) ?? codexNotice;
        const codexMcpFailure = codexMcpStartupFailure(plan.harness, update);
        if (codexMcpFailure) {
          // Never as a tool call (it is synthetic), always as the notice. Skipped when the
          // acquire probe already named this server, so one broken server is one message.
          if (!reportedMcpFailures.has(codexMcpFailure)) {
            reportedMcpFailures.add(codexMcpFailure);
            logger(
              `[mcp] warn: server '${codexMcpFailure}' failed its handshake: ` +
                `status=none reason=harness_startup_failed`,
            );
            run.emitEvent({
              type: "mcp_server_failed",
              serverName: codexMcpFailure,
              reasonCode: "harness_startup_failed",
              message: mcpHandshakeFailureMessage(
                codexMcpFailure,
                "harness_startup_failed",
              ),
            });
          }
          return;
        }
        // Per-tool-call deadline: starts on the announcement, ends on a terminal status. Tracked
        // regardless of the pause-suppression below (a call already timed out must not linger just
        // because a later sibling frame gets suppressed).
        const rawFrame = update as {
          sessionUpdate?: unknown;
          toolCallId?: unknown;
          status?: unknown;
          title?: unknown;
        };
        if (rawFrame?.sessionUpdate === "tool_call" && rawFrame.toolCallId) {
          const name = acpToolName(rawFrame);
          runLimits.noteToolCallStart(
            String(rawFrame.toolCallId),
            toolBudgetMs(name ?? (typeof rawFrame.title === "string" ? rawFrame.title : undefined)),
          );
        } else if (
          rawFrame?.sessionUpdate === "tool_call_update" &&
          rawFrame.toolCallId &&
          (rawFrame.status === "completed" || rawFrame.status === "failed")
        ) {
          runLimits.noteToolCallEnd(String(rawFrame.toolCallId));
        }
        if (!shouldSuppressPausedToolCallUpdate(update, pause)) {
          // Record the emitted tool-call ids (unique, first-seen order): the park folds them
          // into the expected next-history fingerprint so a tool-using turn continues live.
          const frame = update as {
            sessionUpdate?: unknown;
            toolCallId?: unknown;
          };
          if (
            frame?.sessionUpdate === "tool_call" &&
            typeof frame.toolCallId === "string" &&
            frame.toolCallId &&
            !env.lastTurnToolCallIds.includes(frame.toolCallId)
          ) {
            env.lastTurnToolCallIds.push(frame.toolCallId);
          }
          if (
            frame?.sessionUpdate === "tool_call" &&
            typeof frame.toolCallId === "string" &&
            frame.toolCallId
          ) {
            const announced = update as {
              name?: unknown;
              title?: unknown;
              kind?: unknown;
              rawInput?: unknown;
              input?: unknown;
            };
            const existing = approvedExecutionSeeds.get(frame.toolCallId);
            const toolName =
              [acpToolName(announced), announced.title, announced.kind].find(
                (value): value is string =>
                  typeof value === "string" && value.length > 0,
              ) ?? existing?.toolName;
            approvedExecutionSeeds.set(frame.toolCallId, {
              toolCallId: frame.toolCallId,
              toolName,
              args: announced.rawInput ?? announced.input ?? existing?.args,
            });
          }
          const toolCallId =
            typeof rawFrame.toolCallId === "string"
              ? rawFrame.toolCallId
              : undefined;
          if (
            pause.active &&
            (rawFrame.sessionUpdate === "tool_call" ||
              rawFrame.sessionUpdate === "tool_call_update") &&
            rawFrame.status === "completed" &&
            toolCallId &&
            !pause.isPausedToolCall(toolCallId) &&
            !pause.isAllowedExecution(toolCallId)
          ) {
            bufferedPausedCompletedFrames.set(toolCallId, update);
            return;
          }
          run.handleUpdate(update, true);
          if (
            toolCallId &&
            (rawFrame.status === "completed" || rawFrame.status === "failed")
          ) {
            notifyToolCallClosed(toolCallId);
          }
          // A sibling announced after the pause with neither a gate nor an allow cannot execute;
          // the idempotent re-sweep closes it so the client never holds an orphaned part.
          if (pause.active) {
            run.settleOpenToolCalls(
              (id) =>
                pause.isPausedToolCall(id) || pause.isAllowedExecution(id),
              TOOL_NOT_EXECUTED_PAUSED,
            );
          }
        }
      },
      onPermissionRequest: undefined,
    };
    const permissionPlan = permissionsFromRequest(request);
    // The session's answered interaction rows are the ONLY source of an approval decision; an
    // approval envelope in the request messages is not one. The caller reads and claims those
    // rows (`TurnApprovalRows.claimAll`) and hands them in, so this build is SYNCHRONOUS — see
    // the invariant at the top of this function.
    const storedDecisionMap = decisionMapOf(opts.seededDecisions ?? []);
    // Logged even when empty: an empty map on a resume is the case worth seeing.
    logger(
      `[HITL] resume state: decisions=${JSON.stringify([...storedDecisionMap.keys()].map(approvalKeyDigest))}`,
    );

    activeTurn = turn;
    env.currentTurn = turn;
    const decisions = new ConversationDecisions(
      storedDecisionMap,
      extractClientToolOutputs(request),
    );
    const executionGrants = new ApprovedExecutionGrants();
    const seedApprovedExecution = (seed: ParkedApprovedExecution): void => {
      approvedExecutionSeeds.set(seed.toolCallId, seed);
      run.handleUpdate({
        sessionUpdate: "tool_call",
        toolCallId: seed.toolCallId,
        title: seed.toolName,
        kind: seed.toolName,
        rawInput: seed.args,
      });
      // The harness announced this call in an earlier turn and will not announce it again, so
      // this turn's watchdog starts it here (it otherwise never sees the call as open).
      runLimits.noteToolCallStart(seed.toolCallId, toolBudgetMs(seed.toolName));
      pause.markAllowedExecution(seed.toolCallId);
      executionGrants.grant(seed.toolName, seed.args);
    };
    // The server answers the gate of a session write (`resolve_gate`). Only a session turn has an
    // execution for the server to check, so a run with no turn id keeps the card.
    const fetchGateAnswer = request.turnId
      ? buildGateAnswerFetcher({
          callback: toolCallback.runtime,
          runContext: toolRunContext,
          toolSpecs: plan.tools.toolSpecs,
          executionId: request.turnId,
          signal,
          log: logger,
        })
      : undefined;
    const responder =
      deps.responderFactory?.(request) ??
      new ApprovalResponder(
        permissionPlan,
        decisions,
        logger,
        fetchGateAnswer,
      );
    // Every pause seeds the durable interactions plane, whichever gate paused.
    const recordPendingInteraction = (
      token: string,
      toolName: string | undefined,
      toolArgs: unknown,
      kind: "user_approval" | "client_tool" = "user_approval",
      toolCallId?: string,
    ): void => {
      // A gate can open long after the turn started. Resolve the live lease on every attempt:
      // the start-of-turn token expires after about 15 minutes, and a rejected ingest drops the
      // row, which leaves the card waiting in the UI forever.
      if (!credential()) return;
      // Every gate leaves a durable inbox/audit row; workflow references are attribution, not a
      // precondition. The row also carries the turn's effective config when the SDK stamped one,
      // so an out-of-band answer replays THIS turn, not the referenced variant's HEAD.
      void createInteraction(
        sessionId,
        request.turnId ?? "",
        token,
        kind,
        buildInteractionData(request, toolName ?? token, toolArgs, toolCallId),
        credential,
      );
    };
    // Transition the durable interaction row to resolved once its gate is answered. Used both by
    // the cold decision-map path (via attachPermissionResponder) and the live approval resume,
    // which answers the parked gate directly. The turn-start `cancelStaleInteractions` sweep
    // (server.ts) cancels only PENDING gates of OTHER turns, and an answered gate is never
    // pending: the person's answer moved it to responded, and the caller's claim to resolved.
    // Seeded with the tokens the CALLER already claimed: the cold seed, and the warm resume's
    // answers (the coordinator claims each row before it hands the decision in).
    // `TurnApprovalRows` resolves a row before adopting its decision, so those rows are terminal
    // before this turn starts, and any further transition on them is a guaranteed 404. Without
    // this seed a healthy run logged `resolve failed ... HTTP 404` every time — an error line for
    // work that had already succeeded, which is worse than noise: it trains the reader to ignore
    // a real failure.
    const resolvedInteractionTokens = new Set<string>([
      ...(opts.seededDecisions ?? []).map((entry) => entry.token),
      ...(
        (opts.resume ?? opts.settleApprovalsThenPrompt)?.decisions ?? []
      ).map((decision) => decision.interactionToken),
    ]);
    const resolveInteractionToken = (
      token: string,
      verdict?: { approved: boolean; toolCallId: string },
    ): void => {
      const alreadyResolved = resolvedInteractionTokens.has(token);
      resolvedInteractionTokens.add(token);
      if (verdict) {
        run.emitEvent({
          type: "interaction_response",
          id: token,
          kind: "user_approval",
          payload: verdict,
        });
      }
      // The EVENT above still goes out — a re-raised gate answered from a seeded decision is a
      // real answer the UI must see, and suppressing it would leave the approval part stuck in
      // the UI while the run moves on. Only the durable transition is skipped, because the row is
      // already terminal. A claimed token may have emitted this event in an EARLIER turn too, so
      // a client can see it twice for the same id; same id and same payload, so it must be
      // treated as idempotent rather than as two answers.
      if (alreadyResolved) return;
      if (!credential()) return;
      void resolveInteraction(
        sessionId,
        token,
        credential,
        verdict
          ? {
              verdict: verdict.approved ? "approved" : "denied",
              tool_call_id: verdict.toolCallId,
            }
          : undefined,
      );
    };
    const mcpPermissions = mcpPermissionsFromRequest(request, logger);
    const settleBufferedPausedCompletions = (): void => {
      for (const [toolCallId, update] of [
        ...bufferedPausedCompletedFrames.entries(),
      ]) {
        bufferedPausedCompletedFrames.delete(toolCallId);
        if (pause.isPausedToolCall(toolCallId)) continue;
        if (pause.isAllowedExecution(toolCallId)) {
          run.handleUpdate(update, true);
          notifyToolCallClosed(toolCallId);
          continue;
        }
        const frame = update as {
          sessionUpdate?: unknown;
          name?: unknown;
          title?: unknown;
          kind?: unknown;
          rawInput?: unknown;
          input?: unknown;
        };
        const { gate } = buildGateDescriptor(
          // No ACP permission request frame exists for a buffered completion re-check; the
          // tool-call frame alone carries the identity.
          undefined,
          {
            toolCallId,
            name: acpToolName(frame),
            title: frame.title,
            kind: frame.kind,
            rawInput: frame.rawInput,
            input: frame.input,
          },
          run,
          mcpPermissions,
          specsByName,
          plan.acpAgent === "codex",
        );
        const permission = effectivePermission(gate, permissionPlan);
        if (permission === "allow") {
          run.handleUpdate(update, true);
          notifyToolCallClosed(toolCallId);
          continue;
        }
        // Execution of an ask-policy call requires an answered allow; both harness gate paths fail
        // closed. A completed frame during a pause for an unanswered ask-policy call is therefore
        // a cancellation-closure artifact, not evidence of execution.
        if (
          frame.sessionUpdate === "tool_call" &&
          !openToolCallIds().includes(toolCallId)
        ) {
          run.handleUpdate({
            ...(update as Record<string, unknown>),
            status: undefined,
          });
        }
        run.settleOpenToolCalls(
          (id) => id !== toolCallId,
          TOOL_NOT_EXECUTED_PAUSED,
        );
      }
    };
    // `@ag.file` markers: resolve and freeze at the gate, verify and consume at the relay. The
    // relay hook runs on EVERY harness and does not depend on a dialog, which is what keeps a
    // forged request file from executing a commit the guard's non-Pi `ask` pass-through would
    // otherwise let through. Built before the responder because the gate hook is one of its
    // callbacks.
    env.commitAuthorization ??= createCommitAuthorizationState();
    const approvedContent = buildApprovedContentWiring({
      state: env.commitAuthorization,
      isDaytona: plan.isDaytona,
      workspaceCwd: plan.workspace.cwd,
      sandbox: env.sandbox,
      callback: toolCallback.runtime,
      runContext: request.runContext,
      permissionPlan,
      toolSpecs: plan.tools.toolSpecs,
      turnId: request.turnId ?? "",
      sessionId,
      log: logger,
    });
    // The server preview on an agent write's approval card, for both gate paths below.
    const changePreview = buildAgentChangePreviewFetcher({
      callback: toolCallback.runtime,
      // The context the relay binds with: it carries the session id.
      runContext: toolRunContext,
      toolSpecs: plan.tools.toolSpecs,
      signal,
      log: logger,
    });

    // Build the per-turn permission handler WITHOUT attaching to the live session: the
    // session-lifetime `onPermissionRequest` (in acquireEnvironment) routes into it via
    // `currentTurn`. A capturing shim reuses attachPermissionResponder unchanged; its
    // respondPermission delegates to the real session.
    attachPermissionResponder({
      session: {
        onPermissionRequest: (handler: (req: unknown) => void) => {
          turn.onPermissionRequest = handler;
        },
        respondPermission: (id: string, reply: string) =>
          env.session.respondPermission(id, reply),
      },
      run,
      responder,
      acpAgent: plan.acpAgent,
      mcpPermissions,
      log: logger,
      onPause: () => pause.pause(),
      onPausedToolCall: (id) => pause.markPausedToolCall(id),
      onAllowedExecution: (id) => pause.markAllowedExecution(id),
      onAnsweredDeny: (id) => {
        pause.markAnsweredDeny(id);
        // A denied call keeps no approved content. See `onDenied`.
        approvedContent.onDenied(id);
      },
      onNonParkablePause: () => {
        env.nonParkablePauseCount += 1;
      },
      onCreateInteraction: recordPendingInteraction,
      onResolveInteraction: resolveInteractionToken,
      toolSpecsByName: specsByName,
      // Pi runs only: presence of the specs map turns Pi gate envelope detection on AND is how
      // the runner recovers specPermission/readOnlyHint (the envelope carries identity, never
      // policy). Absent for Claude, so a title collision there keeps the base path.
      piToolSpecsByName: plan.isPi
        ? new Map(
            plan.tools.toolSpecs.map((spec) => [
              spec.name,
              {
                permission: spec.permission,
                readOnly: spec.readOnly,
                // callRef tools only: bound paths are runner-filled at execution, so the
                // approval card and decision keys must not carry the model's values for them.
                contextBindings: spec.callRef
                  ? spec.contextBindings
                  : undefined,
              },
            ]),
          )
        : undefined,
      // A resolved custom-tool allow becomes an execution grant the relay guard consumes, so
      // only a dialog-approved (or policy-allowed) call ever executes from the relay dir.
      onPiGateAllowed: (info) =>
        executionGrants.grant(info.toolName, info.args),
      // A Claude/Codex allow for a runner-executed tool becomes an execution grant too, but for
      // the loopback MCP seam rather than the relay: the harness gate has already decided this
      // call, so the seam consumes the grant instead of asking the human a second time.
      onExecutableGateAllowed: (info) =>
        executionGrants.grant(info.toolName, info.args),
      // Runs only after a non-deny verdict, and only for a gate about to pause: a denied call
      // must perform zero workspace reads.
      onResolveApprovedContent: approvedContent.onResolveApprovedContent,
      onResolveChangePreview: changePreview,
      pauseSignal: pause.signal,
      shouldRegateStaleApproval: approvedContent.shouldRegateStaleApproval,
      // Record EVERY parkable permission gate (only in keep-alive park mode) so the dispatch can
      // resume each one live. Fires per pending gate, so parallel gated tool calls in one turn
      // all park, each keyed by its own tool-call id. `info.gateType` names the ACP gate type so
      // the resume answers on the right plane. `approvalGateCount` counts every gate; a gate that
      // lacked a resumable id is counted but not recorded, so the dispatch can tell "every gate
      // is resumable" (count === map size) from "a gate cannot be resumed live".
      onUserApprovalGate: opts.approvalParkMode
        ? (info) => {
            env.approvalGateCount += 1;
            if (!info.permissionId || !info.toolCallId) return;
            const record: ParkedApproval = {
              gateType: info.gateType,
              permissionId: info.permissionId,
              toolCallId: info.toolCallId,
              toolName: info.toolName,
              args: info.args,
              interactionToken: info.interactionToken,
            };
            env.parkedApprovals.set(info.toolCallId, record);
            // The first recorded gate is the per-turn representative for logging and the
            // per-turn-uniform validation reads (gate type, history, credentials).
            env.parkedApproval ??= record;
          }
        : undefined,
    });

    // Repair every drive link (`drives/<slug>`, and `agent-files` for the home drive) once per
    // turn, on EVERY turn: a warm reuse never re-acquires, so a session that lost a link would
    // stay broken for the life of its environment. `inprocess` repairs its links in the command
    // sandbox at the first tool call of the turn (`conversation-workspace.ts`).
    //
    // Here rather than at the top of the function because of the INVARIANT above: no unconditional
    // I/O may delay `attachPermissionResponder`. This is the first point past it.
    //
    // Per turn rather than per tool call: one `lstat` per link per turn on `local`, and one
    // remote command per link per turn on `daytona`, rather than one per tool call. The prompt
    // was written at acquire, so a link lost or regained since then is told this turn.
    // A Claude slash command must lead the prompt (see the superseded-turn note above), so its
    // notices wait: `drive.linked` keeps its old value, and the next turn sends them.
    const deferDriveNotices = plan.acpAgent === "claude" && promptText.trimStart().startsWith("/");
    if (plan.driveOnRunner || plan.isDaytona) {
      for (const drive of env.drives) {
        if (!drive.mountedPath) continue;
        const linked = plan.driveOnRunner
          ? await linkRunDrive(plan.workspace.cwd, drive, drive.mountedPath, { log: logger })
          : await linkRunDriveRemote(env.sandbox as SandboxExec, plan.workspace.cwd, drive, drive.mountedPath, { log: logger });
        if (deferDriveNotices) continue;
        const wasLinked = drive.linked;
        drive.linked = linked;
        if (linked && wasLinked !== false) continue;
        const notices = [
          ...(drive.isHome
            ? [linked ? agentMountAppendix(drive.mountedPath) : agentMountUnavailableAppendix()]
            : []),
          ...(drive.slug
            ? [driveAppendix({ slug: drive.slug, access: drive.access, mountedPath: linked ? drive.mountedPath : undefined })]
            : []),
        ];
        for (const notice of notices.reverse()) {
          promptBlocks.unshift({ type: "text", text: `${notice.text}\n\n` });
        }
      }
    }

    // Files-pane edits and uploads go straight to the store; refresh the mounts' views so this
    // turn's first reads and commands see them. Same place and reason as the link repair above.
    await refreshDriveViewsAtTurnStart(env, plan, logger);

    // Non-Pi loopback tools use the correlation index; Pi's relay toolCallId is already exact.
    env.clientToolRelayRef.current = buildClientToolRelay({
      responder,
      run,
      pause,
      recordPendingInteraction,
      toolCallIndex: plan.isPi ? undefined : env.toolCallIndex,
      onNonParkablePause: () => {
        env.nonParkablePauseCount += 1;
      },
      log: logger,
    });
    env.executableToolGateRef.current =
      !plan.isPi && !plan.isDaytona
        ? buildExecutableToolGate({
            responder,
            run,
            pause,
            recordPendingInteraction,
            toolCallIndex: env.toolCallIndex,
            onNonParkablePause: () => {
              env.nonParkablePauseCount += 1;
            },
            permissionPlan,
            executionGrants,
            resolveChangePreview: changePreview,
            pauseSignal: pause.signal,
            resolveApprovedContent: approvedContent.onResolveApprovedContent,
            log: logger,
          })
        : undefined;

    // The relay dir is sandbox-writable, so every harness rechecks the hard deny boundary
    // against forged files. `ask` consumes a Pi grant but passes for non-Pi after the local
    // loopback gate or Claude's Daytona ACP gate; Codex Daytona remains outside this slice.
    const relayGuard: RelayExecutionGuard = buildRelayExecutionGuard({
      isPi: plan.isPi,
      permissionPlan,
      executionGrants,
    });

    // The semantic gateway gate. It is wired for EVERY harness and every placement, because the
    // relay seam it runs at is the one point all of them pass through and no dialog upstream has
    // decided anything about the integration tool the model named.
    const gatewayGate = buildGatewayToolGate({
      responder,
      run,
      pause,
      recordPendingInteraction,
      toolCallIndex: plan.isPi ? undefined : env.toolCallIndex,
      permissionPlan,
      onNonParkablePause: () => {
        env.nonParkablePauseCount += 1;
      },
      log: logger,
    });

    if (plan.tools.useToolRelay) {
      turn.toolRelay = (deps.startToolRelay ?? startToolRelay)(
        plan.isDaytona
          ? (deps.sandboxRelayHost ?? sandboxRelayHost)(env.sandbox, {
              log: logger,
            })
          : (deps.localRelayHost ?? localRelayHost)(),
        plan.workspace.relayDir,
        plan.tools.toolSpecs,
        toolCallback.runtime,
        toolRunContext,
        env.clientToolRelayRef.current,
        relayGuard,
        {
          log: logger,
          // Derived from the run plan's client-tool pause disposition (the closed set lives at
          // the client-tool boundary; the relay only needs the boolean).
          writePausedAnswer: relayWritesPausedAnswer(
            plan.tools.clientToolPauseDisposition,
          ),
          authorizer: approvedContent.authorizer,
          // M11: the wake source's `wait` declares a signal and had no caller supplying one.
          signal,
          gatewayPolicy: request.gatewayPolicy,
          gatewayGate,
          // The API ends a wait inside the harness's own tool-call limit.
          toolCallBudgetMs: harnessToolCallBudgetMs(plan.acpAgent, plan.isPi),
        },
      );
      // Ordering invariant: the relay's stale-file sweep must complete before the
      // resume's respondPermission or the fresh prompt below can cause a legitimate
      // request, so nothing legitimate can predate the sweep and be swallowed as
      // stale. Optional-chained so a fake relay without `ready` is tolerated, and a
      // sweep failure never kills the turn.
      await turn.toolRelay?.ready?.catch?.(() => {});
    }

    // Capture the append-only transcript boundary before this turn can write into it. Recovery
    // must never attribute an error already present here to the prompt below.
    const piSessionId = env.session?.agentSessionId;
    const piTranscriptCursor =
      plan.isPi && piSessionId
        ? await (plan.isDaytona
            ? capturePiTranscriptCursor(plan.workspace.cwd, piSessionId, {
                sandbox: env.sandbox,
              })
            : capturePiTranscriptCursor(plan.workspace.cwd, piSessionId))
        : undefined;

    // The prompt promise this turn races against the pause signal. A normal/continuation turn
    // sends a fresh prompt; a live approval resume answers the parked gate on the SAME session and
    // continues the ORIGINAL, still-pending prompt promise (the tool then runs with its original
    // byte-exact args). Either way, on a HITL pause the prompt resolves cancelled or never
    // resolves, and the pause signal ends the turn.
    let promptPromise: Promise<unknown>;
    // When the prompt was issued, so a reap after a Stop can tell a process this turn started
    // from one the SESSION started earlier (an stdio MCP server). A resumed turn keeps the
    // resume's own start, which only ever makes the reap more conservative. See `reap-exec.ts`.
    let promptStartedAtMs = Date.now();
    const approvalTransition = opts.resume ?? opts.settleApprovalsThenPrompt;
    if (approvalTransition) {
      // The resume turn owns continued events; each decision answers one parked gate by id.
      // Carried gates keep the shared original prompt pending until a later answer.
      const decisions = approvalTransition.decisions;
      promptPromise = Promise.resolve(decisions[0]?.promptPromise);
      promptPromise.catch(() => {});
      for (const seed of carriedApprovedExecutions) {
        seedApprovedExecution(seed);
      }
      for (const decision of decisions) {
        // Seed this run's trace with the parked tool call so the completing `tool_call_update`
        // closes it and the FE approval part flips to output-available even if the adapter
        // re-announces nothing.
        run.handleUpdate({
          sessionUpdate: "tool_call",
          toolCallId: decision.toolCallId,
          title: decision.toolName,
          kind: decision.toolName,
          rawInput: decision.args,
        });
        // The user already stopped this turn: leave the gate unanswered, so an approved tool does
        // not run. The cancel below ends the parked prompt and closes the call as interrupted.
        if (stoppedInImageWrite) continue;
        // A parked Pi dialog gate resumes on a FRESH turn whose relay and grant ledger are new;
        // grant the approved call here so the extension's execute record (written right after the
        // confirm resolves) passes the relay guard. Claude resumes grant too — harmlessly, no
        // guard consults it.
        if (decision.reply === "once") {
          approvedExecutionSeeds.set(decision.toolCallId, {
            toolCallId: decision.toolCallId,
            toolName: decision.toolName,
            args: decision.args,
          });
          // Same as `seedApprovedExecution`: the approved call runs now, without a new announcement.
          runLimits.noteToolCallStart(
            decision.toolCallId,
            toolBudgetMs(decision.toolName),
          );
          pause.markAllowedExecution(decision.toolCallId);
          executionGrants.grant(decision.toolName, decision.args);
        }
        // A live-resume deny closes the seeded call as a failed tool call; flag it so the egress
        // projects `tool-output-denied` (a decline), mirroring the cold decision-map deny path.
        if (decision.reply === "reject") {
          run.markToolCallDenied(decision.toolCallId);
          pause.markAnsweredDeny(decision.toolCallId);
          // Before the harness is answered, and for the same reason as the ACP deny path above:
          // the records this call parked on must not outlive the human's "no".
          approvedContent.onDenied(decision.toolCallId);
        }
        // Answer this gate on the live session. Each parked gate holds its OWN pending
        // `respondPermission` on the harness, so answering them one by one settles each
        // independently — an approve and a deny in the same turn each land on the right call.
        await env.session.respondPermission(
          decision.permissionId,
          decision.reply,
        );
        // The gate is answered: resolve its durable interaction row (the parked pending row the
        // cold path would otherwise resolve via its decision map). Only carried-forward ids were
        // re-marked paused, so answered calls stream their terminal frames normally.
        resolveInteractionToken(decision.interactionToken, {
          approved: decision.reply === "once",
          toolCallId: decision.toolCallId,
        });
        logger(
          `[keepalive] resume answered gate reply=${decision.reply} tool=${loggableToolName(decision.toolName, decision.args)}`,
        );
      }
      // The harness still holds carried gates inside the original prompt, so the turn must end
      // paused again — but pause() both destroys the live session and settles the race signal
      // below, so pausing here would kill a freshly-approved execution mid-flight and the
      // paused-settle would replace its REAL result with the UNKNOWN sentinel (issue #5907).
      // Give each answered/allowed execution its closure window FIRST, on the same per-call
      // bound the paused-settle uses, then re-arm the pause and let the normal park path
      // refresh the carried gates' approval TTL. Pi is exempt on purpose: it prepares the whole
      // batch before executing any call, so while a carried sibling gate is pending closure is
      // impossible and the paused-settle's park-and-carry branch owns those spans.
      if (opts.resume && opts.resume.carriedForward.length > 0) {
        if (!plan.isPi) {
          const answeredAllowed = decisions.filter(
            (decision) => decision.reply === "once",
          );
          await Promise.all(
            answeredAllowed.map((decision) =>
              waitForToolCallClosure(
                decision.toolCallId,
                callClosureWaitMs(decision.toolName),
              ),
            ),
          );
        }
        pause.pause();
      }
    } else {
      promptStartedAtMs = Date.now();
      // A Stop during an image write: there is nothing to send, only the cancel below.
      promptPromise = stoppedInImageWrite
        ? Promise.reject(new Error("stopped before the prompt"))
        : Promise.resolve(env.session.prompt(promptBlocks));
      promptPromise.catch(() => {});
    }
    // A user Stop aborts `signal`. That abort does NOT reach the harness: the signal is handed to
    // `SandboxAgent.start` for its health wait only, never to the ACP transport or the prompt
    // request, so the prompt promise below stays pending and the harness keeps working. (An earlier
    // comment here claimed the abort severed the harness fetch. It does not, which is why the
    // cancelled branch has to send a real `session/cancel` — see `cancel-turn.ts`.)
    //
    // So the race is won by the abort event itself. Resolve to CANCELLED both when the abort lands
    // first AND when the prompt rejection lands first while already aborted, so the outcome is
    // deterministic regardless of ordering. A real (non-abort) prompt rejection is re-thrown into
    // the shared catch.
    const cancelled = new Promise<typeof CANCELLED>((resolve) => {
      if (signal?.aborted) resolve(CANCELLED);
      else
        signal?.addEventListener("abort", () => resolve(CANCELLED), {
          once: true,
        });
    });
    const racePrompt = (pending: Promise<unknown>) =>
      Promise.race([
        pending.then(
          (value) => value,
          (err) => {
            if (signal?.aborted) return CANCELLED;
            if (codexNotice && isCodexTurnFailure(err)) {
              // A gateway refusal takes the folded-refusal path below, which strips its marker.
              if (carriesGatewayRefusalMarker(codexNotice)) return { stopReason: "end_turn" };
              throw new Error(codexNotice, { cause: err });
            }
            throw err;
          },
        ),
        pause.signal.then(() => PAUSED),
        runLimitTripped.then(() => RUN_LIMIT_TRIPPED),
        cancelled,
      ]);
    let raced = await racePrompt(promptPromise);
    // The response of a parked prompt this turn finished before its second prompt. Each prompt
    // reports only its own work, so a runner-traced turn reports both (the paused turn reported
    // none).
    let settledPromptResult: unknown;
    if (
      opts.settleApprovalsThenPrompt &&
      raced !== PAUSED &&
      raced !== RUN_LIMIT_TRIPPED &&
      raced !== CANCELLED &&
      !pause.active
    ) {
      // The request ends in a NEW user turn. Finish applying the interaction decision to the old
      // prompt first, then make the request's actual work a regular prompt. Without this second
      // prompt the runner silently answers the old denied tool call and drops the new text. The
      // old prompt was raced above, so a harness that opened another gate after the denial pauses
      // this turn instead of hanging unwatched. `continuation` makes promptBlocks the fresh tail.
      settledPromptResult = raced;
      await harnessTrace.beginNextPrompt(run, runRedactor);
      promptStartedAtMs = Date.now();
      promptPromise = Promise.resolve(env.session.prompt(promptBlocks));
      promptPromise.catch(() => {});
      raced = await racePrompt(promptPromise);
    }
    // A tripped run-limit ends the turn as an error: throw into the shared catch below so the
    // trace is flushed and the caller's teardown reclaims the (wedged) sandbox.
    if (raced === RUN_LIMIT_TRIPPED || outputLimitReason) {
      if (!outputLimitReason && runLimitKind && runLimitKind !== "ttfb")
        await stopHarnessAfterLimit(promptPromise);
      throw runLimitPublicError ?? new Error(runLimitReason ?? "run limit tripped");
    }
    let stopReason =
      raced === CANCELLED
        ? "cancelled"
        : raced === PAUSED || pause.active
          ? "paused"
          : (raced as any)?.stopReason;
    // THE TURN'S OWN WORK IS OVER HERE. Everything below is teardown: draining gates, writing
    // the transcript, exporting the trace, deciding whether to park. That takes hundreds of
    // milliseconds, and the execution stays registered for all of it, so a Stop arriving now
    // would abort a run that has already finished. The abort would change no outcome and would
    // still make the teardown treat the run as aborted, which DESTROYS the warm environment
    // instead of parking it. Marked here rather than where the caller awaits this function,
    // because that window is precisely what lies between the two.
    if (stopReason !== "paused" && request.sessionId && request.turnId) {
      noteExecutionSettled(request.sessionId, request.turnId);
    }
    // Terminalization drains queued gates, classifies pause-time completions, and gives allowed
    // executions their original per-call bound before the orphan sweep closes the turn.
    if (stopReason === "paused") {
      await pause.waitForEventDrain();
      settleBufferedPausedCompletions();
      if (outputLimitReason) throw new Error(outputLimitReason);
      // A gateway run passes TWO gates on ONE tool-call id: the ACP gate on the outer `run_tool`,
      // whose spec permission is `allow` and which therefore marks an allowed execution, and the
      // gateway's semantic gate on the TARGET action, which answers `ask` and parks that same id.
      // A call that is both cannot close — the human has not answered yet — so waiting for its
      // closure burns the whole tool-call bound before the turn can end. Exclude it here, at the
      // computation, rather than at the wait below: this list also seeds `parkedApprovedExecutions`
      // on the Pi batch branch, where a parked call has no seed and would be carried and
      // re-announced next turn as an approved execution it never was.
      // Before the gateway, allowed and paused were disjoint by construction.
      const openAllowedExecutions = openToolCallIds().filter(
        (id) => pause.isAllowedExecution(id) && !pause.isPausedToolCall(id),
      );
      // NOT scoped to a resume. Pi batches on the FIRST turn too, and the first turn is where a
      // user meets it: the model asks for a Read and a Bash together, the Read answers `allow`
      // and the Bash parks, and the allowed Read then never closes because Pi will not execute
      // any call in the batch while a sibling gate is open. With `opts.resume` in this predicate
      // that turn took the wait below and sat on the 30-minute per-tool-call bound. It never
      // parked, never emitted `done`, and its alive watchdog kept beating `running=true`, so
      // every durable continuation aimed at the next turn was refused for want of ownership.
      // (Browser pass 2026-09-04, sessions d66e2920 at 17:32Z and 6d06f624 at 17:57Z. A healthy
      // gated turn shows the Read's `tool_result` BEFORE the Bash gate — sequential, so nothing
      // is open at pause time. The two failures show the two gates back to back with no result
      // between them, which is the parallel batch.)
      const piBatchBlockedByApproval = Boolean(
        plan.isPi && opts.approvalParkMode && env.parkedApprovals.size > 0,
      );
      if (piBatchBlockedByApproval) {
        // Pi prepares every call in a parallel batch before it executes any of them. While a
        // sibling gate is pending, closure is impossible, so carry the approved spans and park.
        for (const toolCallId of openAllowedExecutions) {
          const seed = approvedExecutionSeeds.get(toolCallId) ?? {
            toolCallId,
            toolName: undefined,
            args: undefined,
          };
          parkedApprovedExecutions.set(toolCallId, seed);
          run.settleOpenToolCalls(
            (id) => id !== toolCallId,
            APPROVED_EXECUTION_RESULT_UNKNOWN,
          );
        }
      } else {
        await Promise.all(
          openAllowedExecutions.map(async (toolCallId) => {
            const closed = await waitForToolCallClosure(
              toolCallId,
              callClosureWaitMs(approvedExecutionSeeds.get(toolCallId)?.toolName),
            );
            if (closed) return;
            run.settleOpenToolCalls(
              (id) => id !== toolCallId,
              APPROVED_EXECUTION_RESULT_UNKNOWN,
            );
          }),
        );
      }
      settleBufferedPausedCompletions();
      run.settleOpenToolCalls(
        (id) => pause.isPausedToolCall(id) || pause.isAllowedExecution(id),
        TOOL_NOT_EXECUTED_PAUSED,
      );
      const unexpectedOpenToolCallIds = openToolCallIds().filter(
        (id) => !pause.isPausedToolCall(id),
      );
      if (unexpectedOpenToolCallIds.length > 0) {
        logger(
          "[HITL] paused-turn transcript invariant left non-gated calls open: " +
            unexpectedOpenToolCallIds.join(","),
        );
      }

      if (isCooperativeCancelAbort(signal)) {
        stopReason = "cancelled";
      }
      if (request.sessionId && request.turnId) {
        noteExecutionSettled(request.sessionId, request.turnId);
      }
    }
    // A cold pause or a user Stop ends the prompt with a cancel. Its answer is the only report of
    // the work before the cancel: the runner raced past the prompt, and a later turn counts only
    // its own work. Pi reports that work in its usage sidecar instead (drained below).
    let cancelledPromptResult: unknown;
    if (stopReason === "paused" && coldPauseCancelSent && !plan.isPi) {
      coldPauseSettling = true;
      cancelledPromptResult = await awaitEndingPrompt(
        promptPromise,
        resolveColdPauseUsageSettleMs(),
      );
    }
    if (stopReason === "cancelled") {
      env.parkedApprovals.clear();
      env.parkedApproval = undefined;
      env.approvalGateCount = 0;
      parkedApprovedExecutions.clear();
      // Tell the HARNESS to stop before anything else. The abort only made the runner stop
      // waiting; without this the harness still holds an open prompt and a running tool, and the
      // sandbox could never be parked. A settled cancel is what earns the warm park below; see
      // `cancel-turn.ts`.
      const cancel = await cancelHarnessTurn({
        sandbox: env.sandbox,
        sessionId: env.session?.id,
        promptPromise,
        log: logger,
      });
      // The harness never saw a message that was stopped during an image write, so its session is
      // no resume point: the next turn replays the transcript, which has the message.
      cancelSettled = cancel.settled && !stoppedInImageWrite;
      // A settled cancel means the prompt already answered, so this read does not wait. The
      // frames of the cancel window keep their normal routing: a Stop honors real completions.
      if (cancel.settled && !plan.isPi) {
        cancelledPromptResult = await awaitEndingPrompt(
          promptPromise,
          resolveColdPauseUsageSettleMs(),
        );
      }
      // Codex may leave its shell child running inside the sandbox we are about to park (codex-acp
      // 2.18.0 kills it on cancel, 2.8.0 did not); Pi and Claude kill theirs. Reap it here, never
      // in the bridge: the Codex shell is a child of a vendored Rust binary the JS bridge holds no
      // pid for, and a bridge patch would ship only through a Daytona snapshot rebuild. This cleanup
      // is best effort; the stopped TTL bounds leftovers without changing the harness-confirmed park
      // and continuity decision.
      if (cancel.settled && plan.acpAgent === "codex") {
        let reapError: unknown;
        const reap = await reapLeakedExecChildren({
          sandbox: env.sandbox,
          sandboxAgentPort: sandboxAgentServerPort(env.sandbox?.sandboxId),
          turnElapsedMs: Date.now() - promptStartedAtMs,
          log: logger,
        }).catch((error) => {
          reapError = error;
          return undefined;
        });
        if (reapResultHasCleanupMiss(reap)) {
          logger(
            `stage=harness_reap cleanup_miss=true skipped=${reap?.skipped ?? "unknown"}` +
              (reapError ? ` error=${String(reapError).slice(0, 120)}` : ""),
          );
        }
      }
      // The harness has been asked to stop, so the Pi trace port and the environment teardown must
      // not ask again. Their `destroySession` also aborts `env.mcpAbort`, which belongs to the
      // ENVIRONMENT and must survive a park (the approval-park path skips it for the same reason).
      if (cancel.requested) env.sessionDestroyRequested = true;
      // The user Stopped the turn: let any in-flight frames settle, honor real completions that
      // already arrived, then settle every STILL-open tool call with the interrupt sentinel so the
      // transcript closes HONESTLY — no orphaned "running" parts, no synthetic success. A deliberate
      // human halt is not retryable; steer surfaces any new instruction as the next turn's prompt.
      await pause.waitForEventDrain().catch(() => {});
      settleBufferedPausedCompletions();
      run.settleOpenToolCalls(() => false, INTERRUPTED_BY_USER);
    }
    const result = raced === PAUSED || raced === CANCELLED ? undefined : raced;
    // A parkable pause this turn: hand the still-pending prompt promise to EVERY parked record so a
    // later resume can await the same continuation (there is one prompt per turn, so every gate
    // shares it). Set after the race so `promptPromise` exists.
    if (opts.approvalParkMode && pause.active && env.parkedApprovals.size > 0) {
      for (const record of env.parkedApprovals.values()) {
        record.promptPromise = promptPromise;
      }
    }
    // A stopped turn aborts its in-flight relayed calls instead of draining them; a turn that
    // parked an approval keeps them, because its harness resumes and still reads their answers.
    await turn.toolRelay?.stop({
      abortInFlight:
        stopReason === "cancelled" &&
        !(opts.approvalParkMode && env.parkedApprovals.size > 0),
    });
    if (stopReason === "cancelled") {
      // `agent_settled` publishes Pi's partial native trace. Ask the adapter to finish that lifecycle
      // before draining; the outer environment teardown would otherwise cancel Pi only after the
      // spool had already timed out and then sweep the late batch.
      await harnessTrace.cancelBeforeDrain();
    }
    logger(`prompt stopReason=${stopReason}`);

    // Pi publishes the usage sidecar immediately before its native trace batch. Draining that
    // batch first is therefore the cross-filesystem publication barrier for both local and
    // Daytona runs. Runner-traced harnesses still need usage before trace finalization so the
    // runner can stamp it on its own span.
    //
    // A pause that destroyed the Pi session (no approval park) ends the prompt for good: Pi
    // publishes the partial trace and usage of the work before the pause as it stops. Drain them
    // here too, so this turn reports that usage instead of racing Pi's write. A parked prompt is
    // still running and publishes on the turn that resumes it.
    let traceFinish =
      plan.isPi && (stopReason !== "paused" || env.sessionDestroyRequested)
        ? await harnessTrace.finish()
        : undefined;
    // Pi traces the parked prompt under the paused turn's trace, and the platform totals that trace
    // from those spans. Its usage stays out of this turn's, which would count it on a second root.
    // A pure approval resume runs only the parked prompt, so it reports no usage at all.
    const turnPromptResult = plan.isPi
      ? result
      : combinePromptResults(
          settledPromptResult,
          result ?? cancelledPromptResult,
        );
    const resolvedUsage =
      plan.isPi && opts.resume
        ? undefined
        : await resolveRunUsage({
            sandbox: env.sandbox,
            usageOutPath: plan.workspace.usageOutPath,
            isDaytona: plan.isDaytona,
            promptResult: turnPromptResult,
            streamUsage: run.usage(),
          });
    const isClaude = harnessKindOf(plan.harness) === "claude";
    const usage = isClaude
      ? claudeTurnUsage(resolvedUsage, env)
      : resolvedUsage;
    run.setTokenDetail?.(
      promptTokenDetail(turnPromptResult, { perModel: isClaude }),
    );
    run.setUsage(usage);
    turn.usageSettled = true;
    if (!plan.isPi && stopReason !== "paused") {
      traceFinish = await harnessTrace.finish();
    }
    const nativeTraceBatches = traceFinish?.pickedUpBatches;

    // A provider can fail after useful text or tools. Only the newest assistant record
    // after this turn's cursor decides whether a completed Pi prompt actually failed.
    const swallowedPiError =
      plan.isPi &&
      stopReason === "end_turn" &&
      piTranscriptCursor
        ? // The helper derives the transcript location from
          // `piSessionWorkspaceDir(plan.workspace.cwd)`, the same shared helper
          // `configurePiSessionWorkspace` used to point Pi at it. On Daytona the
          // transcript lives inside the remote sandbox, so it is read through the
          // sandbox's file API here, before teardown takes the only copy with it.
          await (plan.isDaytona
            ? findSwallowedPiError(plan.workspace.cwd, piTranscriptCursor, {
                sandbox: env.sandbox,
              })
            : findSwallowedPiError(plan.workspace.cwd, piTranscriptCursor))
        : undefined;
    // A harness that folded the gateway's refusal into its ANSWER rather than raising it.
    //
    // OR28: Codex reports the refusal as the assistant's only message. codex-acp 2.18.0 then
    // rejects the prompt, which `racePrompt` turns back into this ending; 2.8.0 ended `end_turn`,
    // so the run was reported as a SUCCESS — HTTP 200, `stop_reason: end_turn`, the refusal
    // sitting in the transcript as if the model had said it. That is the worst of the three
    // harnesses: Pi and Claude at least fail. The marker the gateway stamps into every typed
    // refusal is what identifies it; a plain 403 with no marker is left alone, because only the
    // marker distinguishes our refusal from a model quoting one.
    //
    // The accumulated assistant text is the only place that refusal exists, and it has to be
    // read here: the decision feeds the stop reason `finish()` is called with, so it cannot
    // wait for `finish()`'s return value. Harness recovery chatter never reaches this text —
    // the adapters keep retries off the assistant channel — so anything here is the answer.
    const visibleOutput = run.output().trim();
    const swallowedGatewayRefusal =
      !swallowedPiError &&
      stopReason !== "paused" &&
      stopReason !== "cancelled" &&
      carriesGatewayRefusalMarker(visibleOutput)
        ? parseGatewayErrorDetail(visibleOutput)
        : undefined;
    let swallowedError: string | undefined;
    let swallowedDetail = swallowedGatewayRefusal;
    // The gateway's own `policy_denied` (a lost access, or its spending check) gets its sentence.
    const swallowedPolicyDenial = classifyGatewayPolicyDenial(swallowedGatewayRefusal);
    if (swallowedPolicyDenial) {
      const denied = swallowedPolicyDenial;
      swallowedError = denied.message;
      swallowedDetail = denied.detail;
      run.recordError(swallowedError, request.modelConnection?.provider);
      run.emitEvent(errorEventWithDetail(denied.message, denied.code, denied.detail));
    } else if (swallowedGatewayRefusal) {
      const personFacing = personFacingGatewayRefusal(visibleOutput);
      swallowedError = personFacing?.message ?? swallowedGatewayRefusal.message;
      run.recordError(swallowedError, request.modelConnection?.provider);
      run.emitEvent({
        type: "error",
        message: swallowedError,
        code:
          (personFacing?.code as RunErrorCode | undefined) ??
          (isUpstreamFailure(swallowedGatewayRefusal)
            ? (swallowedGatewayRefusal.code as RunErrorCode)
            : "runner_error"),
        detail: swallowedGatewayRefusal,
      });
    } else if (swallowedPiError) {
      // THE ORDINARY PATH FOR A SUBSCRIPTION AUTH FAILURE ON PI. Pi does not throw a provider
      // refusal; it writes the refusal into its transcript and ends the turn with `end_turn`, so
      // the `catch` below never sees it. The recovery therefore has to run here as well.
      const swallowedRecovery = await subscriptionRecovery(
        new Error(swallowedPiError),
      );
      const classified =
        swallowedRecovery?.classified ??
        classifyRunError(
          new Error(swallowedPiError),
          plan.harness,
          request.modelConnection?.provider,
          {
            connection: {
              slug: request.connection?.slug,
              deployment: request.modelConnection?.deployment,
            },
            // The recovery path needs the same signal as the catch below. Pi records the
            // provider's refusal in its transcript and ends the turn cleanly, so a credential
            // race that arrives THIS way is the identical failure wearing a different shape —
            // and without the predicate it would still be reported as the user's key problem.
            daytonaCredentialFresh: reportCredentialRace,
            unknownText: plan.unknownErrorText,
          },
        );
      swallowedError = classified.message;
      swallowedDetail = classified.detail;
      run.recordError(swallowedError, request.modelConnection?.provider);
      run.emitEvent(
        errorEventWithDetail(classified.message, classified.code, classified.detail),
      );
    }
    // A shutdown cancels like a Stop, but nobody stopped this turn. It ends with an error the
    // client offers to retry; the cancel's park and continuity stay those of a Stop.
    const endedByShutdown =
      stopReason === "cancelled" && isRunnerShutdownAbort(signal);
    if (endedByShutdown) {
      run.recordError(RUNNER_RESTARTING_MESSAGE);
      run.emitEvent(
        errorEventWithDetail(RUNNER_RESTARTING_MESSAGE, "execution_lost"),
      );
    }
    if (nativeTraceBatches === 0 && !swallowedError) {
      await harnessTrace.emitMissingBatchFallback(run);
    }

    if (outputLimitReason) throw new Error(outputLimitReason);
    const output = run.finish(
      swallowedError || endedByShutdown ? "error" : stopReason,
    );
    await run.flush();
    const turnEndedAt = new Date().toISOString();

    if (swallowedError) {
      // A failed turn may have left a partial turn in the native transcript: roll it back, or
      // drop the resume point.
      await settleFailedTurnContinuity();
      // The envelope is attached HERE, because the message has had the marker stripped out:
      // `withGatewayErrorDetail` scans the text and would find nothing left to recover.
      return {
        ok: false,
        error: swallowedError,
        ...(swallowedDetail ? { errorDetail: swallowedDetail } : {}),
      };
    }

    // Which endings are a faithful resume point, and may therefore advance the in-memory resume
    // pointer and complete the durable ledger row.
    //
    //  - A completed execution, as it always has been.
    //  - A user Stop the HARNESS confirmed. `cancelSettled` is the same proof that earns the warm
    //    park in `shouldPark`: the harness answered the cancelled prompt, so it is idle and its
    //    native transcript holds a short but FINISHED turn. Nothing more will be written into it.
    //
    // A stopped turn has to take this path, not just the park, because the park alone is
    // process-local. `hydrateHarnessSessionFromDurable` refuses to re-seed the store from a row
    // without `end_time`, so a Stop used to leave its row forever incomplete and the session lost
    // its native harness session on the next runner restart or pool eviction: the rebuild went
    // cold and the conversation survived only as replayed text.
    //
    // Still dropped, unchanged: a pause has not finished authoring the turn, and an UNSETTLED
    // cancel leaves the harness in an unknown state, possibly still writing. Both fall back to
    // cold replay, which is the always-correct floor.
    //
    // Also dropped: a turn whose native transcript did not reach durable storage (an in-runner
    // harness saves it at the turn's end, bounded). Loading that transcript after a restart would
    // silently leave the turn out of the model's context; the replay keeps it.
    const nativeHistorySaved =
      (
        env.session as Partial<InRunnerSessionHandle> | undefined
      )?.nativeHistorySaved?.() !== false;
    const turnIsResumePoint =
      stopReason !== "paused" && (stopReason !== "cancelled" || cancelSettled);
    // Every ending but a pause has spent this turn's index, resume point or not. Without this a
    // warm environment parked after an unrecorded turn would hand the next fresh prompt the
    // same index, and the turn-start write refuses a fresh prompt on a written index.
    if (stopReason !== "paused" && sessionId && env.continuityTurnIndex !== undefined)
      continuityStore.restoreLatestTurn(sessionId, env.continuityTurnIndex);
    if (turnIsResumePoint && !nativeHistorySaved) {
      logger(
        `[continuity] native transcript behind the turn's records session=${sessionId ?? "-"}; ` +
          "the next cold turn replays",
      );
      invalidateContinuity(sessionId, plan.harness, deps);
    } else if (
      turnIsResumePoint &&
      env.continuityTurnIndex !== undefined &&
      sessionId
    ) {
      const agentSessionId = env.session?.agentSessionId;
      if (agentSessionId) {
        (deps.sessionContinuityStore ?? sessionContinuityStore).record(
          sessionId,
          plan.harness,
          agentSessionId,
          env.continuityTurnIndex,
        );
      }

      const completeTurn = sessionTurnClient.complete;
      if (turnLedgerContext && completeTurn) {
        await completeTurn(
          turnLedgerContext.sessionId,
          turnLedgerContext.turnIndex,
          {
            agentSessionId,
            endTime: turnEndedAt,
            // The tracer's settled usage of this turn; none when the turn resolved none (a Pi
            // approval resume reports its usage under the paused turn).
            ...(usage ? { usage } : {}),
          },
          { authorization: credential(), log: logger },
        ).catch(() => {});
      }
    } else if (stopReason === "paused" || stopReason === "cancelled") {
      // A pause, or a cancel the harness never confirmed: the turn stopped mid-write, so the
      // native transcript may hold a partial turn nobody can describe.
      invalidateContinuity(sessionId, plan.harness, deps);
    }

    return {
      ok: true,
      output,
      messages: output ? [{ role: "assistant", content: output }] : [],
      events: emit ? [] : run.events(),
      // The tracer's usage: the counts its model span carries (see `setUsage`).
      usage: run.usage(),
      stopReason,
      ...(stopReason === "cancelled" ? { cancelSettled } : {}),
      capabilities: {
        ...env.capabilities,
        streamingDeltas: !!emit && env.capabilities.streamingDeltas,
      },
      sessionId,
      model: env.model ?? request.model,
      traceId: resultTraceId,
    } as AgentRunResult;
  } catch (err) {
    let classified = classifyRunError(
      err,
      plan.harness,
      request.modelConnection?.provider,
      {
        authFault: () => describeCodexSubscriptionAuthFault(plan),
        modelConnection: request.modelConnection,
        connection: {
          slug: request.connection?.slug,
          deployment: request.modelConnection?.deployment,
        },
        daytonaCredentialFresh: reportCredentialRace,
        unknownText: plan.unknownErrorText,
      },
    );
    // A hosted subscription run has no vault key, so the generic "add a key" advice would send the
    // user after something this run never uses. The runner asks the provider whether the login is
    // really dead and asks the API whether a newer one exists, so the frame that goes out carries
    // subscription copy: either "sign in again" or "the sign-in was renewed, send it again".
    const recovery = await subscriptionRecovery(err);
    if (recovery) classified = recovery.classified;
    const error = outputLimitReason ?? classified.message;
    await harnessTrace.cancelBeforeDrain();
    const traceFinish = await harnessTrace.finish();
    const nativeTraceBatches = traceFinish?.pickedUpBatches;
    // A valid native Pi batch already carries the harness failure. Otherwise preserve the
    // runner-owned error and usage fallback under the caller trace context.
    if (harnessTrace.runnerEmitsSpans) {
      otel?.recordError(error, request.modelConnection?.provider);
    } else if (nativeTraceBatches === 0) {
      await harnessTrace.emitMissingBatchFallback(otel, error);
    }
    otel?.emitEvent(errorEventWithDetail(error, outputLimitReason ? "output_limit_exceeded" : classified.code, classified.detail));
    // An aborted turn may have left a partial turn in the native transcript: roll it back, or
    // drop the resume point.
    const turnRowCompleted = await settleFailedTurnContinuity();
    // finish() must not throw uncaught — tracing must not mask the run error.
    try {
      otel?.finish("error");
    } catch {}
    await otel?.flush().catch(() => {});
    // A TTFB trip is the one failure the dispatch can retry: that timer is cancelled by the first
    // progress event of any kind, so reaching it proves the turn emitted nothing and therefore did
    // nothing — re-prompting cannot repeat work that never happened. Restricted to a FRESH prompt:
    // a resume or continuation carries earlier work, and the catch above has already settled this
    // turn's interaction rows and transcript continuity, so replaying one is not idempotent. An
    // approval reply is excluded for the same reason: the settle above already spent the decision
    // it carries, so a second run could act on it twice. A cancelled turn is the user's own Stop
    // and is never retried.
    const stalledBeforeFirstResponse =
      runLimitKind === "ttfb" &&
      !opts.resume &&
      !opts.continuation &&
      !opts.settleApprovalsThenPrompt &&
      !approvalReplyOnly &&
      !signal?.aborted;
    // A stalled attempt did nothing, so its row is finished; the next turn closes it.
    if (stalledBeforeFirstResponse && turnLedgerForFailure && !turnRowCompleted)
      continuityStore.noteStalledTurn(turnLedgerForFailure.sessionId, {
        turnIndex: turnLedgerForFailure.turnIndex,
        endTime: new Date().toISOString(),
      });
    return {
      ok: false,
      error,
      ...(classified.detail ? { errorDetail: classified.detail } : {}),
      ...(stalledBeforeFirstResponse
        ? { stalledBeforeFirstResponse: true }
        : {}),
      // Structured so the dispatch can tell this refusal from a broken session: it must not
      // delete the environment or retry cold, and the caller may send the message again.
      // Structured so a client reads the class, not the prose (the SDK takes `failure_code` from it).
      ...(classified.code === ACCESS_DENIED_CODE ? { errorDetail: accessDeniedDetail() } : {}),
      ...(classified.code === TURN_INDEX_TAKEN_CODE
        ? {
            errorDetail: {
              code: TURN_INDEX_TAKEN_CODE,
              message: error,
              retryable: true,
              next_step: "Send the message again.",
            },
          }
        : {}),
    };
  } finally {
    platformCredentialLease?.release();
    toolCallback.release();
    // Release every run-limits timer (idempotent, never re-arms on a late event) on EVERY path.
    runLimits.dispose();
    // Same contract for the sandbox liveness probe: one timer, released on EVERY path.
    sandboxLiveness?.dispose();
    // This turn owns its relay: stop it on EVERY exit path (the happy path already stopped it
    // after the prompt; stop is safe to repeat, matching the old finally). Null it afterwards so
    // a later `destroy()` — possibly after the dispatch cleared the sink — cannot double-stop or
    // orphan it.
    await activeTurn?.toolRelay?.stop().catch(() => {});
    if (activeTurn) activeTurn.toolRelay = undefined;
    // Release the turn's frozen approval bytes unless a gate parked on them. A parked approval
    // is the ONE case that must survive: the human is about to answer it, and the resume commits
    // the exact bytes they saw. Everything else — a finished turn, an abort, a denial, a crash —
    // drops the whole store, which is the backstop against a long-lived parked session leaking
    // megabytes of frozen content.
    if (env.parkedApprovals.size === 0) env.commitAuthorization = undefined;
  }
}

/**
 * Replace Claude Code's session-wide running cost with this turn's share, and remember the
 * reading on the live environment for the next turn.
 */
function claudeTurnUsage(
  usage: AgentUsage | undefined,
  env: { harnessCostReading?: number; loadedFromContinuity: boolean },
): AgentUsage | undefined {
  if (!usage || usage.cost == null) return usage;
  const cost = turnCostFromRunningTotal(
    usage.cost,
    env.harnessCostReading,
    env.loadedFromContinuity,
  );
  env.harnessCostReading = usage.cost;
  const { cost: _runningTotal, ...tokens } = usage;
  return cost == null ? tokens : { ...tokens, cost };
}
