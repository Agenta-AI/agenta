import { acpToolName } from "../../acp-tool-name.ts";
import type {
  AgentEvent,
  ResolvedToolSpec,
  ToolPermission,
} from "../../protocol.ts";
import {
  decisionToReply,
  loggableToolName,
  type ClientToolVerdict,
  type PermissionDecision,
  type Responder,
} from "../../responder.ts";
import {
  piBuiltinIdentity,
  type GateDescriptor,
  type Verdict,
} from "../../permission-plan.ts";
import {
  parsePiGateEnvelope,
  type PiGateEnvelope,
} from "./pi-gate-envelope.ts";
import type { AgentChangePreviewFetcher } from "../../tools/agent-change-preview.ts";
import { redactContextBoundArgs } from "../../tools/relay.ts";
import { bareToolName } from "./client-tools.ts";
import {
  mcpToolPermission,
  type McpPermissionTable,
  type McpServerPermissions,
} from "./runtime-policy.ts";

/** The parkable ACP gate types a paused turn can record. */
export type ParkedApprovalGateType =
  "claude-acp-permission" | "codex-acp-permission" | "pi-acp-permission";

/** The permission metadata the runner recovers per tool for a Pi gate (the identity-only
 *  envelope carries no policy). Keyed by resolved tool name. */
export interface PiToolSpecMeta {
  permission?: ToolPermission;
  readOnly?: boolean;
  /** Present only for callRef tools; drives approval-args redaction (bound paths are overwritten
   *  from runContext at execution, so the card and decision keys must not show the model's values). */
  contextBindings?: Record<string, string>;
}

export interface AttachPermissionResponderInput {
  session: any;
  run: {
    emitEvent: (event: AgentEvent) => void;
    events?: () => AgentEvent[];
    /** Flag the gated call as a deny so its closing failed result projects `tool-output-denied`. */
    markToolCallDenied?: (toolCallId: string | undefined) => void;
    /** Whether the pause already closed this call as not executed (see `ParkRun`). */
    wasForceSettled?: (toolCallId: string) => boolean;
  };
  responder: Responder;
  /** The ACP adapter in this run, used only where permission frame contracts differ. */
  acpAgent?: string;
  /** Per-server MCP permission tables, from `runtime-policy.ts` intake. */
  mcpPermissions?: McpPermissionTable;
  /**
   * Called when a gate pauses the turn. The orchestration loop uses this to end the turn
   * gracefully because a paused Claude turn never resolves `session.prompt()` on its own.
   */
  onPause?: () => void;
  log?: (msg: string) => void;
  /** Called with the ACP tool-call id when a gate pauses the turn. */
  onPausedToolCall?: (id: string) => void;
  /** Called before an allow reply can release the harness to execute this tool call. */
  onAllowedExecution?: (id: string) => void;
  /** Called before a deny reply so its failed terminal frame remains authoritative. */
  onAnsweredDeny?: (id: string) => void;
  /**
   * Called when a NON-parkable pause happens this turn (a client-tool ACP gate, which cannot be
   * answered across a turn boundary on the live session). The keep-alive dispatch reads this to
   * keep a turn that mixes an approval gate with a client-tool pause on the cold path, since only
   * the cold path can multiplex that mixed set. An approval gate does NOT fire it.
   */
  onNonParkablePause?: () => void;
  /**
   * Called on pause to record the pending gate as an interaction (fire-and-forget). `toolCallId`
   * is the harness's id for the gated call, which is NOT the interaction token (that is the
   * permission gate's id). Both ride the live `interaction_request` event; persisting the tool-call
   * id too is what lets a caller working from the durable row alone name the right call.
   */
  onCreateInteraction?: (
    token: string,
    toolName: string | undefined,
    toolArgs: unknown,
    kind: "user_approval" | "client_tool",
    toolCallId: string | undefined,
  ) => void;
  /** Called after a stored decision was successfully forwarded to the harness. */
  onResolveInteraction?: (
    token: string,
    verdict?: { approved: boolean; toolCallId: string },
  ) => void;
  /**
   * Fires for EVERY parkable ACP permission gate that resolves to pendingApproval. Keep-alive
   * uses it to record every parked permission id / tool-call id (for a live resume via
   * `respondPermission`, keyed by tool-call id) and to count how many gates are pending this
   * turn. It never fires for a client-tool gate (`pauseClientTool`), which fires
   * `onNonParkablePause` instead and stays on the cold path.
   */
  onUserApprovalGate?: (info: {
    permissionId: string;
    toolCallId: string;
    toolName: string | undefined;
    args: unknown;
    interactionToken: string;
    /** Which gate paused, so the park record can resume it on the right plane. */
    gateType: ParkedApprovalGateType;
  }) => void;
  /** Fires when a Pi CUSTOM-TOOL gate resolves to allow (author/policy/stored-decision). The
   *  runner records an execution grant so the relay guard accepts exactly this approved call;
   *  builtins never reach the relay, so they do not fire it. */
  onPiGateAllowed?: (info: { toolName: string; args: unknown }) => void;
  /**
   * Fires when a Claude/Codex gate for a RUNNER-EXECUTED tool (`executor: "relay"`) resolves to
   * allow. Those tools reach the runner a second time, at the loopback `agenta-tools` MCP
   * `tools/call` seam, which runs its own gate. Without this grant an `ask` tool would prompt
   * twice for one call: once natively, then again at the seam. The grant lets the seam pass the
   * exact approved call through while every unapproved one still parks (fail closed). Harness
   * builtins (`executor: "harness"`) never reach the seam, so they do not fire it.
   */
  onExecutableGateAllowed?: (info: {
    toolName: string | undefined;
    args: unknown;
  }) => void;
  /**
   * Resolve and freeze the workspace content a gated call references, returning the manifest
   * the approval card renders (paths, sizes, digests, executable bits, and the diff for a field
   * replaced from one file).
   *
   * Called ONLY after a non-deny verdict, and only for a gate that is about to pause. That
   * ordering is a security property, not a nicety: a denied call must perform ZERO workspace
   * reads, because reading a file for a call that will never run leaks its existence and its
   * content into runner memory, spends the turn's byte budget, and on Daytona runs a process
   * inside the sandbox for a call the policy already refused.
   *
   * A failure fails the gate CLOSED: no card is shown, no authorization is minted, and nothing
   * executes. The human must never be asked to approve a change the runner could not render in
   * full — in particular a replacement whose old side could not be fetched, since approving a
   * new text without the text it replaces is the one thing the card exists to prevent.
   */
  onResolveApprovedContent?: (input: {
    toolName: string | undefined;
    toolCallId: string | undefined;
    args: unknown;
  }) => Promise<
    | { ok: true; manifest?: unknown }
    | {
        ok: false;
        reason: string;
        /**
         * The structured account of WHY, when the failure was a marker that could not resolve.
         *
         * `MarkerResolutionError.toDetail()`: the failure code, the path the model named, the
         * operation it sat in, a next step, and `available` — the entries that DO exist under the
         * import root. The reader computes all of it and the resolver used to keep only
         * `error.message`, so the one thing that names the correction was discarded one frame
         * before anyone could use it.
         *
         * READ THE CEILING ON THIS BEFORE BUILDING ON IT: `PermissionReply` is `"once" | "always"
         * | "reject"`, a bare enum with no text, so answering the gate cannot carry any of this to
         * the MODEL. Today it reaches the operator log. Delivering it to the model needs a channel
         * that does not exist on this path; see the block above `resolveApprovedContent`.
         */
        detail?: Record<string, unknown>;
      }
  >;
  /**
   * The server preview of an agent write (`edit_agent_config`, `create_agent`): old and new
   * value per changed path. It rides the approval event as `preview`. Unlike the approved
   * content above it never fails the gate: no preview, and the card shows the proposed values.
   */
  onResolveChangePreview?: AgentChangePreviewFetcher;
  /**
   * Resolves when the turn pauses. A card that still waits for its preview stops waiting
   * then and opens without it, so a sibling gate's pause never ends the turn before the card
   * exists.
   */
  pauseSignal?: Promise<unknown>;
  /**
   * Whether a REPLAYED approval must not answer this gate, so the gate asks again.
   *
   * A cold resume destroys the environment, and with it the frozen bytes the human approved. The
   * conversation still carries their `{approved: true}`, and `decide()` will hand it back as an
   * `allow`. Executing on the strength of it would run content nobody saw, so
   * `execution-authorization.md` 7.2 says the runner must ignore that answer, resolve the source
   * again, and present a NEW card. Without this the call proceeds to the relay and dies there with
   * `authorization_missing`, which spends the human's approval and shows them a failed tool call.
   *
   * Consulted for every `allow`, and the callback decides. It has the permission plan, which is
   * what separates the two kinds of allow: a policy allow is section 4's explicit exception and
   * must still resolve inline, while an allow under an `ask` permission can only have come from a
   * stored answer.
   */
  shouldRegateStaleApproval?: (input: {
    gate: GateDescriptor;
    toolCallId: string | undefined;
  }) => boolean;
  /**
   * Resolved tool specs by name for the Pi gates. PRESENCE marks a Pi run and turns Pi gate
   * envelope detection on; it must stay absent for Claude. The pre-filter is the dialog TITLE,
   * and a Claude gate whose ACP title happens to be the literal dialog title (editing a file
   * named after it, a bash command equal to it) has no envelope and would be auto-rejected
   * where the base path pauses or resolves it normally. The map itself is how the runner
   * recovers `specPermission`/`readOnlyHint` (the envelope carries identity, never policy), so
   * detection and metadata recovery are inseparable by construction.
   */
  piToolSpecsByName?: ReadonlyMap<string, PiToolSpecMeta>;
  /**
   * The run's REAL resolved tool specs, by bare spec name, for every harness (Claude and Pi
   * alike). This is the only source of a tool's true `permission`/`readOnly`: the ACP tool-call
   * object the harness hands back carries no spec field the runner ever populates (`spec`,
   * `toolSpec`, `resolvedTool`, `tool` were a vestigial probe — nothing sets them), so without
   * this map a harness gate's approval card silently fell back to the plan default instead of
   * showing the tool's actual permission.
   */
  toolSpecsByName?: ReadonlyMap<string, ResolvedToolSpec>;
}

/** Wire ACP permission reverse-RPC into the runner's event stream and responder policy. */
export function attachPermissionResponder({
  session,
  run,
  responder,
  acpAgent,
  mcpPermissions = new Map(),
  onPause,
  log,
  onPausedToolCall,
  onAllowedExecution,
  onAnsweredDeny,
  onNonParkablePause,
  onCreateInteraction,
  onResolveInteraction,
  onUserApprovalGate,
  onPiGateAllowed,
  onExecutableGateAllowed,
  onResolveApprovedContent,
  onResolveChangePreview,
  pauseSignal,
  shouldRegateStaleApproval,
  piToolSpecsByName,
  toolSpecsByName,
}: AttachPermissionResponderInput): void {
  session.onPermissionRequest((req: any) => {
    void handleRequest(req).catch((err) => {
      log?.(`[HITL] permission handling failed: ${errorMessage(err)}`);
      onPause?.();
    });
  });

  const isCodex = acpAgent === "codex";

  // The emitted payload carries a COPY of the ACP toolCall stamped with `resolvedName` (the
  // gate's stable anchor) and any args recovered from an earlier event. The Vercel egress
  // prefers these stable fields over the drift-prone title/kind display fields. This stamping
  // never mutates the inbound ACP object. (The one deliberate inbound mutation is the Pi gate's
  // id/args normalization in `handlePiGate`, which must happen in place so every downstream read
  // sees the envelope's real identity, with `rawInput` set to the gate's REDACTED args.)
  const stampResolvedName = (toolCall: any, gate: GateDescriptor): any => {
    if (!toolCall || typeof toolCall !== "object") return toolCall;
    return {
      ...toolCall,
      ...(gate.toolName ? { resolvedName: gate.toolName } : {}),
      ...(toolCall.rawInput === undefined &&
      toolCall.input === undefined &&
      gate.args !== undefined
        ? { rawInput: gate.args }
        : {}),
    };
  };

  // A gate for a call the pause already closed as not executed parks nothing (see `ParkRun`).
  // No reply goes to the harness, as for any pause, so the turn must end cold: a live session
  // would keep waiting on this request after the resume answers the gate that parked.
  const skipForceSettled = (toolCallId: string | undefined): boolean => {
    if (!toolCallId || !run.wasForceSettled?.(toolCallId)) return false;
    onNonParkablePause?.();
    onPause?.();
    return true;
  };

  // Only a paused gate creates a durable row; resolving an auto-allowed gate's id would 404.
  const createdInteractionIds = new Set<string>();

  // A pause sends NO harness reply, ever. Replying `reject` would make Claude emit a failed
  // tool call ("User refused permission") whose `tool_result {isError}` overwrites the
  // approval prompt on the same tool-call id (the F-024 clobber). The turn instead ends via
  // `onPause` (session teardown resolves the RPC as cancelled, not rejected) and the next
  // turn's stored decision answers the re-raised gate.
  const pauseUserApproval = async (
    req: any,
    id: string,
    gate: GateDescriptor,
    gateType: ParkedApprovalGateType,
    manifest?: unknown,
    resolvePreview?: () =>
      | Promise<Record<string, unknown> | undefined>
      | undefined,
  ): Promise<void> => {
    // Signal the parkable gate so a keep-alive resume can record the pending permission id and
    // count every pending gate. Each gate emits its own card: there is no per-turn cap, so N
    // gated calls in one turn all render and all park (the plural approval path).
    const toolCallId = stringValue(req?.toolCall?.toolCallId);
    if (skipForceSettled(toolCallId)) return;
    onUserApprovalGate?.({
      permissionId: id,
      toolCallId: toolCallId ?? "",
      toolName: gate.toolName,
      args: gate.args,
      interactionToken: interactionEventId(id, toolCallId),
      gateType,
    });
    const eventId = interactionEventId(id, toolCallId);
    if (toolCallId) onPausedToolCall?.(toolCallId);
    // Fetched after the call is marked paused, so a sibling gate that pauses the turn
    // meanwhile does not settle this call as an orphan.
    const pending = resolvePreview?.();
    const preview = pending
      ? await Promise.race([
          pending,
          ...(pauseSignal ? [pauseSignal.then(() => undefined)] : []),
        ])
      : undefined;
    run.emitEvent({
      type: "interaction_request",
      id: eventId,
      kind: "user_approval",
      payload: {
        toolCallId,
        toolCall: stampResolvedName(req?.toolCall, gate),
        availableReplies: stringArray(req?.availableReplies),
        options: req?.options,
        // The manifest rides the LIVE event only. It carries the readable substance of the
        // change (a diff, file digests), and the durable interaction row below deliberately
        // keeps only the model's own arguments: the resolved content must not be persisted
        // into an interaction row on every gated commit.
        ...(manifest === undefined ? {} : { manifest }),
        // Live event only, like the manifest: it is derived from the stored configuration,
        // and the durable row keeps the model's own arguments.
        ...(preview === undefined ? {} : { preview }),
        // A user MCP tool's server and the tool name that server advertises, which the card's
        // "Always auto-approve" writes into that server's policy. The harness-rendered name
        // (`mcp__a__b__c`) cannot be split back into the two reliably, so the gate states them.
        ...(gate.mcpTool
          ? {
              mcpServer: gate.mcpTool.server,
              mcpToolName: gate.mcpTool.toolName,
            }
          : {}),
      },
    });
    createdInteractionIds.add(eventId);
    onCreateInteraction?.(
      eventId,
      gate.toolName,
      gate.args,
      "user_approval",
      toolCallId,
    );
    onPause?.();
  };

  /**
   * Whether an `allow` is a replayed answer with nothing behind it, so the gate must ask again.
   */
  const isStaleApproval = (
    verdict: Verdict,
    gate: GateDescriptor,
    toolCallId: string | undefined,
  ): boolean => {
    if (verdict.kind !== "allow") return false;
    if (!shouldRegateStaleApproval?.({ gate, toolCallId })) return false;
    log?.(
      `[HITL] a replayed approval cannot answer this gate tool=${loggableToolName(gate.toolName)}; ` +
        `resolving again and asking once more`,
    );
    return true;
  };

  /**
   * Pause a gate that is about to ask a human, resolving any approved content first.
   *
   * Ordering: the verdict is already known to be non-deny when this runs, so a denied call
   * never reaches a workspace read. A resolution failure denies the gate rather than showing a
   * card, because a card the runner could not build in full would ask for an approval that
   * means less than it appears to.
   */
  const pauseWithApprovedContent = async (
    req: any,
    id: string,
    gate: GateDescriptor,
    gateType: ParkedApprovalGateType,
    availableReplies: string[],
    toolCallId: string | undefined,
  ): Promise<void> => {
    const preview = onResolveChangePreview
      ? () =>
          onResolveChangePreview({
            toolName: gate.toolName,
            toolCallId,
            args: gate.args,
          })
      : undefined;
    if (!onResolveApprovedContent) {
      await pauseUserApproval(req, id, gate, gateType, undefined, preview);
      return;
    }
    const outcome = await onResolveApprovedContent({
      toolName: gate.toolName,
      toolCallId,
      args: gate.args,
    });
    if (outcome.ok) {
      await pauseUserApproval(
        req,
        id,
        gate,
        gateType,
        outcome.manifest,
        preview,
      );
      return;
    }
    // The structured detail, when the failure was an unresolvable marker. `available` is the
    // useful field: a wrong path is nearly always a near miss, and this names what is really
    // there. It used to be computed by the reader and dropped here.
    //
    // WHAT THIS LINE CANNOT DO, STATED SO NOBODY BUILDS ON A WRONG ASSUMPTION. It reaches the
    // OPERATOR, not the model. Answering a gate is `session.respondPermission(id, reply)` where
    // `PermissionReply` is `"once" | "always" | "reject"` — a bare enum with no room for text —
    // so the model is told only that its call was rejected, and the harness authors even that
    // wording. A model that mistyped a path is therefore informed that its change was DENIED,
    // which reads as a human refusing rather than a file being absent, and it has no way to tell
    // the difference. That is the same class `denial-text.ts` exists for, one layer up, and it
    // cannot be closed from this call site.
    const detail = outcome.detail;
    log?.(
      `[HITL] approved-content resolution failed id=${id} tool=${gate.toolName}: ` +
        `${outcome.reason}${detail ? ` ${formatResolutionDetail(detail)}` : ""}` +
        `; deny (fail closed)`,
    );
    if (!id) {
      onPause?.();
      return;
    }
    await replyPermission(id, "deny", availableReplies, toolCallId);
  };

  /**
   * A server `allow` at the gate (`resolve_gate`) takes the step a card takes before the call
   * runs: the call's `@ag.file` markers are resolved and their records minted, or the commit
   * check refuses the call with `authorization_missing`. A resolution failure refuses the call,
   * as it does for a card. Returns whether the call may go on.
   */
  const takeServerAllow = async (
    verdict: Verdict,
    gate: GateDescriptor,
    id: string,
    availableReplies: string[],
    toolCallId: string | undefined,
  ): Promise<boolean> => {
    if (verdict.kind !== "allow" || !verdict.byGateAnswer) return true;
    if (onResolveApprovedContent) {
      const outcome = await onResolveApprovedContent({
        toolName: gate.toolName,
        toolCallId,
        args: gate.args,
      });
      if (!outcome.ok) {
        log?.(
          `[HITL] approved-content resolution failed id=${id} tool=${gate.toolName}: ` +
            `${outcome.reason}; deny (fail closed)`,
        );
        await replyPermission(id, "deny", availableReplies, toolCallId);
        return false;
      }
    }
    return true;
  };

  const pauseClientTool = (
    req: any,
    id: string,
    gate: GateDescriptor,
    spec: ResolvedToolSpec,
  ): void => {
    const toolCallId = stringValue(req?.toolCall?.toolCallId);
    if (skipForceSettled(toolCallId)) return;
    // A client-tool ACP pause cannot be answered on the live session across a turn boundary, so
    // flag the turn non-parkable: a turn that mixes this with an approval gate stays cold.
    onNonParkablePause?.();
    const eventId = interactionEventId(id, toolCallId);
    if (toolCallId) onPausedToolCall?.(toolCallId);
    run.emitEvent({
      type: "interaction_request",
      id: eventId,
      kind: "client_tool",
      payload: {
        toolCallId,
        toolCall: stampResolvedName(req?.toolCall, gate),
        toolName: gate.toolName,
        input: gate.args,
        render: spec.render,
      },
    });
    createdInteractionIds.add(eventId);
    onCreateInteraction?.(
      eventId,
      gate.toolName,
      gate.args,
      "client_tool",
      toolCallId,
    );
    onPause?.();
  };

  // A cold responder has no local creation set, so its stored decision carries the original token.
  const resolveAfterReply = (
    id: string,
    verdict?: { approved: boolean; toolCallId: string },
    interactionToken?: string,
  ): void => {
    const token = createdInteractionIds.delete(id) ? id : interactionToken;
    if (!token) return;
    onResolveInteraction?.(token, verdict);
  };

  const replyPermission = async (
    id: string,
    decision: PermissionDecision,
    availableReplies: string[],
    toolCallId?: string,
    interactionToken?: string,
  ): Promise<void> => {
    // The daemon normalizes Codex's gate-specific option ids to once/always/reject, so this
    // shared mapping selects only allow_once or the one-call reject/decline option.
    // A deny replies `reject`, which makes the harness close the call as a FAILED tool call. Flag
    // the id first so the closing result carries `denied` and the egress renders a decline, not a
    // breakage. (A malformed-envelope / unknown-builtin fail-closed reject goes through
    // `rejectRequest`, not here, so it stays a plain error — it is not a user/policy denial.)
    if (decision === "deny") {
      run.markToolCallDenied?.(toolCallId);
      if (toolCallId) onAnsweredDeny?.(toolCallId);
    }
    // Mark before replying because an allow can release the harness synchronously and its first
    // execution frame must already be protected from a concurrently active pause sweep.
    if (decision === "allow" && toolCallId) onAllowedExecution?.(toolCallId);
    try {
      await session.respondPermission(
        id,
        decisionToReply(decision, availableReplies) as any,
      );
    } catch (err) {
      log?.(
        `[HITL] reply failed id=${id} decision=${decision}: ${errorMessage(err)}`,
      );
      onPause?.();
      return;
    }
    resolveAfterReply(
      id,
      {
        approved: decision === "allow",
        toolCallId: toolCallId ?? id,
      },
      interactionToken,
    );
  };

  const replyClientTool = async (
    id: string,
    verdict: Exclude<ClientToolVerdict, { kind: "pendingApproval" }>,
    availableReplies: string[],
  ): Promise<void> => {
    try {
      await session.respondPermission(
        id,
        clientToolReply(verdict, availableReplies) as any,
      );
    } catch (err) {
      log?.(
        `[HITL] reply failed id=${id} decision=${verdict.kind}: ${errorMessage(err)}`,
      );
      onPause?.();
      return;
    }
    resolveAfterReply(id);
  };

  // A bare reject that answers the harness WITHOUT touching the durable interactions plane (no
  // row was created for a request the runner refuses before classifying it). Used for a
  // malformed Pi gate envelope and an unknown builtin name: fail closed so an unapproved tool
  // never runs. A request with no answerable id pauses instead (matching the base path), so the
  // in-sandbox confirm dies with the teardown rather than hanging until the turn timeout.
  const rejectRequest = async (
    id: string,
    availableReplies: string[],
  ): Promise<void> => {
    if (!id) {
      onPause?.();
      return;
    }
    try {
      await session.respondPermission(
        id,
        decisionToReply("deny", availableReplies) as any,
      );
    } catch (err) {
      log?.(`[HITL] reject failed id=${id}: ${errorMessage(err)}`);
      onPause?.();
    }
  };

  /**
   * A Pi gate that rode `ctx.ui.confirm`: classify from the envelope identity, not from the
   * spec-less dialog strings. The tool-call id is normalized to the envelope's REAL id BEFORE
   * anything reads `req.toolCall` (the descriptor, pause bookkeeping, the emitted card, and the
   * park record all key on it); the emitted card's `rawInput` is set to the gate's REDACTED
   * args (bound paths stripped for a contextBindings tool, verbatim otherwise) so it renders
   * like a relay-gate card without showing model values the execution will overwrite.
   */
  const handlePiGate = async (
    req: any,
    id: string,
    availableReplies: string[],
    envelope: PiGateEnvelope,
  ): Promise<void> => {
    const gate = buildPiGateDescriptor(
      envelope,
      piToolSpecsByName,
      mcpPermissions,
    );
    // An unrecognized tool name (builtin OR custom) fails closed. The envelope is
    // sandbox-origin and untrusted; letting the raw name through would resolve it against the
    // run's default permission and put a fabricated tool name on the human's approval card.
    if (!gate) {
      log?.(
        `[HITL] pi-gate unknown ${piGateSubject(envelope.gate)} ` +
          `${JSON.stringify(envelope.toolName)} id=${id}; reject (fail closed)`,
      );
      await rejectRequest(id, availableReplies);
      return;
    }
    const toolCall = req?.toolCall;
    if (toolCall && typeof toolCall === "object") {
      toolCall.toolCallId = envelope.toolCallId;
      toolCall.rawInput = gate.args;
    }
    if (log) {
      log(
        `[HITL] pi-gate id=${id} ` +
          JSON.stringify({
            gate: envelope.gate,
            toolCallId: envelope.toolCallId,
            toolName: gate.toolName,
            executor: gate.executor,
            specPermission: gate.specPermission,
            readOnlyHint: gate.readOnlyHint,
          }),
      );
    }
    const verdict = await responder.onPermission({
      id,
      toolCallId: envelope.toolCallId,
      availableReplies,
      gate,
      raw: req,
    });
    if (
      verdict.kind === "pendingApproval" ||
      (!verdict.byGateAnswer &&
        isStaleApproval(verdict, gate, envelope.toolCallId)) ||
      !id
    ) {
      await pauseWithApprovedContent(
        req,
        id,
        gate,
        "pi-acp-permission",
        availableReplies,
        envelope.toolCallId,
      );
      return;
    }
    if (
      !(await takeServerAllow(verdict, gate, id, availableReplies, envelope.toolCallId))
    )
      return;
    // The grant must exist BEFORE the harness reply: the extension writes the execute record
    // the moment the confirm resolves, and the relay guard consumes the grant to accept it.
    if (verdict.kind === "allow" && envelope.gate === "pi-custom-tool") {
      onPiGateAllowed?.({ toolName: gate.toolName!, args: gate.args });
    }
    await replyPermission(
      id,
      verdict.kind,
      availableReplies,
      envelope.toolCallId,
      verdict.interactionToken,
    );
  };

  async function handleRequest(req: any): Promise<void> {
    const id = stringValue(req?.id) ?? "";
    const availableReplies = stringArray(req?.availableReplies);

    // A Pi gate rides `ctx.ui.confirm` under the fixed dialog title. Detect it FIRST, before the
    // spec-less classification below: without this the gate would key as `agenta-approval` with
    // dialog-string args (wrong identity on cards, the decision map, and policy). Detection runs
    // ONLY on a Pi run (`piToolSpecsByName` present): the pre-filter is the TITLE, so a Claude
    // gate whose title collides with the dialog title must take the base path, not the
    // fail-closed reject. With detection on, a matching title whose envelope does not parse
    // fails closed (reject), never falls through — under a default-allow plan a fallthrough
    // would confirm an unapproved execution.
    if (piToolSpecsByName) {
      const piGate = parsePiGateEnvelope(req);
      if (piGate.matched) {
        if (!piGate.envelope) {
          log?.(
            `[HITL] pi-gate malformed envelope id=${id}; reject (fail closed)`,
          );
          await rejectRequest(id, availableReplies);
          return;
        }
        await handlePiGate(req, id, availableReplies, piGate.envelope);
        return;
      }
    }

    const toolCall = req?.toolCall;
    // Codex sends the approval BEFORE the `tool_call` frame that carries the arguments, so the
    // gate has to let that frame land or it mints an authorization for a call it cannot see. Only
    // a frame that arrived WITHOUT arguments waits, so every other harness is untouched.
    if (
      isCodex &&
      toolCall?.rawInput === undefined &&
      toolCall?.input === undefined
    ) {
      await awaitRecordedToolCallArgs(run, toolCall?.toolCallId, log);
    }
    const { gate, spec } = buildGateDescriptor(
      req,
      toolCall,
      run,
      mcpPermissions,
      toolSpecsByName,
      isCodex,
    );
    // Ground truth for HITL debugging: how the harness named this gate, without its arguments.
    // The stable anchor (gate.toolName) vs the drift-prone display fields is what a live
    // session needs to diagnose a resume-key mismatch; keep this greppable via `[HITL]`.
    if (log) {
      const args = gate.args;
      log(
        `[HITL] ACP gate id=${id} ` +
          JSON.stringify({
            toolCallId: toolCall?.toolCallId,
            anchor: loggableToolName(gate.toolName),
            specName: spec?.name,
            title: loggableToolName(toolCall?.title),
            kind: toolCall?.kind,
            executor: gate.executor,
            argKeys:
              args && typeof args === "object"
                ? Object.keys(args)
                : typeof args,
          }),
      );
    }

    if (spec?.kind === "client") {
      const verdict = await responder.onClientTool({
        id,
        toolCallId: stringValue(toolCall?.toolCallId),
        gate,
        raw: req,
      });
      if (verdict.kind === "pendingApproval" || !id) {
        pauseClientTool(req, id, gate, spec);
        return;
      }
      await replyClientTool(id, verdict, availableReplies);
      return;
    }

    const toolCallId = stringValue(toolCall?.toolCallId);
    const verdict = await responder.onPermission({
      id,
      toolCallId,
      availableReplies,
      gate,
      raw: req,
    });
    if (
      verdict.kind === "pendingApproval" ||
      (!verdict.byGateAnswer && isStaleApproval(verdict, gate, toolCallId)) ||
      !id
    ) {
      await pauseWithApprovedContent(
        req,
        id,
        gate,
        isCodex ? "codex-acp-permission" : "claude-acp-permission",
        availableReplies,
        toolCallId,
      );
      return;
    }
    if (!(await takeServerAllow(verdict, gate, id, availableReplies, toolCallId)))
      return;
    // The grant must exist BEFORE the harness reply: the harness issues the gated `tools/call`
    // the moment it is allowed, and the loopback MCP seam consumes the grant to let it through
    // instead of prompting a second time for the same call.
    if (verdict.kind === "allow" && gate.executor === "relay") {
      onExecutableGateAllowed?.({ toolName: gate.toolName, args: gate.args });
    }
    await replyPermission(
      id,
      verdict.kind,
      availableReplies,
      toolCallId,
      verdict.interactionToken,
    );
  }
}

/**
 * Build the `GateDescriptor` for a Pi gate from the envelope identity plus the runner's own
 * resolved specs (the envelope carries identity, never policy).
 *
 * `pi-builtin` maps to `executor: "harness"` with the builtin's canonical rule name and
 * read-only hint from `piBuiltinIdentity`. `pi-custom-tool` maps to `executor: "relay"` with
 * the spec's author permission and read-only hint recovered by name, so an author-allow tool
 * stays instant-allow, an author-deny tool stays instant-deny, and a read-only builtin
 * auto-allows. An UNKNOWN name (a builtin outside the canonical set, or a custom tool with no
 * resolved spec) returns undefined so the caller rejects it: the sandbox-origin envelope must
 * not resolve a fabricated name against the default permission or put it on the approval card.
 */
export function buildPiGateDescriptor(
  envelope: PiGateEnvelope,
  piToolSpecsByName: ReadonlyMap<string, PiToolSpecMeta> | undefined,
  mcpPermissions: McpPermissionTable = new Map(),
): GateDescriptor | undefined {
  if (envelope.gate === "pi-builtin") {
    const identity = piBuiltinIdentity(envelope.toolName);
    if (!identity) return undefined;
    return {
      executor: "harness",
      toolName: identity.ruleName,
      readOnlyHint: identity.readOnly,
      args: envelope.input,
    };
  }
  if (envelope.gate === "pi-mcp-tool") {
    // The envelope states IDENTITY; the policy is read here, from the run's own request. A server
    // the run did not configure fails closed rather than falling to the default permission: the
    // envelope is sandbox-origin, and a fabricated server name must not become an `allow_reads`
    // decision on a tool nobody configured.
    const entry = envelope.mcpServer
      ? mcpPermissions.get(envelope.mcpServer)
      : undefined;
    if (!entry) return undefined;
    return {
      executor: "harness",
      toolName: envelope.toolName,
      // The MCP slot, same as the ACP harnesses use, so one ladder decides for every harness.
      serverPermission: mcpToolPermission(entry, envelope.mcpTool),
      args: envelope.input,
      ...(envelope.mcpServer && envelope.mcpTool
        ? {
            mcpTool: {
              server: envelope.mcpServer,
              toolName: envelope.mcpTool,
            },
          }
        : {}),
    };
  }
  // A custom-tool name with no matching resolved spec fails closed too: the envelope is
  // sandbox-origin, and without a spec there is no recovered policy — falling through would
  // resolve a fabricated or mismatched name against the run's default permission.
  if (!piToolSpecsByName?.has(envelope.toolName)) return undefined;
  const spec = piToolSpecsByName.get(envelope.toolName);
  return {
    executor: "relay",
    toolName: envelope.toolName,
    specPermission: toolPermission(spec?.permission),
    readOnlyHint:
      typeof spec?.readOnly === "boolean" ? spec.readOnly : undefined,
    // Context-bound paths are overwritten from runContext at execution; the approval card and
    // the stored-decision key must not carry the model's values for them.
    args: redactContextBoundArgs(envelope.input, spec?.contextBindings),
  };
}

/**
 * The identity the runner already recorded for this tool-call id via the `session/update`
 * `tool_call` event. Used when the ACP permission frame omits or drifts its own identity.
 */
/**
 * How long a gate waits for the harness's own `tool_call` event before giving up on it.
 *
 * Codex sends the permission request BEFORE the matching `tool_call` frame. Measured on the
 * preview stack the gap was 28 ms, and the gate ran first every time. Since the frame is the ONLY
 * source of arguments for a Codex MCP approval, a gate that does not wait for it has no arguments
 * at all, which is not a display problem: `mintForGate` finds no `@ag.file` markers in undefined
 * arguments, mints nothing, and the human then approves a card whose commit can never execute.
 *
 * The budget is generous against the observed gap and still short against a human. It is spent
 * only on a Codex frame that arrived without arguments, so no other harness pays for it.
 */
const RECORDED_TOOL_CALL_WAIT_MS = 750;
const RECORDED_TOOL_CALL_POLL_MS = 10;

/**
 * Wait, briefly, for the recorded `tool_call` to carry arguments.
 *
 * Bounded and fail-open on purpose. If the frame never arrives the gate proceeds exactly as it
 * does today, with no arguments, because a HITL gate that hangs is worse than one that asks about
 * a call it cannot fully describe. The timeout is logged so the failure is visible rather than
 * inferred from a downstream `authorization_missing`.
 */
async function awaitRecordedToolCallArgs(
  run: { events?: () => AgentEvent[] },
  toolCallId: unknown,
  log?: (msg: string) => void,
): Promise<void> {
  if (typeof toolCallId !== "string" || !toolCallId || !run.events) return;
  const deadline = Date.now() + RECORDED_TOOL_CALL_WAIT_MS;
  while (Date.now() < deadline) {
    if (recordedToolCall(run, toolCallId)?.args !== undefined) return;
    await new Promise((resolve) =>
      setTimeout(resolve, RECORDED_TOOL_CALL_POLL_MS),
    );
  }
  log?.(
    `[HITL] no recorded tool_call arguments for ${toolCallId} after ` +
      `${RECORDED_TOOL_CALL_WAIT_MS}ms; the gate proceeds without arguments`,
  );
}

/**
 * Unwrap a Codex MCP `tool_call` input to the tool's OWN arguments.
 *
 * Codex records an MCP call's input as the JSON-RPC envelope `{tool, server, arguments}`, where
 * Claude records the arguments directly. Everything downstream of the gate reads the Claude
 * shape: `findAllMarkers` looks for `workflow_revision.delta.operations` at the TOP level, so on
 * an envelope it finds no `@ag.file` markers, `mintForGate` mints nothing, and the commit the
 * human just approved dies with `authorization_missing`. `substitute` and the execution-time
 * digest match on the same top-level shape, so minting the envelope would not have worked
 * either — the gate has to see what the tool will actually be called with.
 *
 * Anything that is not exactly that envelope passes through untouched, so a tool whose own
 * arguments happen to include a `tool` field is not mistaken for one.
 */
function unwrapMcpEnvelope(args: unknown): unknown {
  if (!isPlainObject(args)) return args;
  if (typeof args.tool !== "string" || typeof args.server !== "string") {
    return args;
  }
  return isPlainObject(args.arguments) ? args.arguments : args;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordedToolCall(
  run: { events?: () => AgentEvent[] },
  toolCallId: unknown,
): { name?: string; args?: unknown } | undefined {
  if (typeof toolCallId !== "string" || !toolCallId || !run.events)
    return undefined;
  let recorded: { name?: string; args?: unknown } | undefined;
  for (const event of run.events()) {
    if (event.type !== "tool_call" || event.id !== toolCallId) continue;
    recorded ??= {};
    if (event.name) recorded.name = event.name;
    if (event.input !== undefined) recorded.args = event.input;
  }
  return recorded;
}

/**
 * Resolve the gate AND the real spec it was resolved against (needed by the client-tool pause,
 * which reads `spec.render`). The ACP tool-call carries no spec field the runner ever populates
 * — resolve the harness's own display name first (same anchor priority as before), then look up
 * the real spec by its bare name (a Claude MCP title arrives as `mcp__agenta-tools__<name>`;
 * strip that prefix so the lookup hits). This is the ONLY source of a tool's true
 * `permission`/`readOnly`, so both the approval card and this descriptor come from one lookup.
 */
export function buildGateDescriptor(
  request: any,
  toolCall: any,
  run: { events?: () => AgentEvent[] },
  mcpPermissions: McpPermissionTable,
  toolSpecsByName: ReadonlyMap<string, ResolvedToolSpec> | undefined,
  isCodex: boolean,
): { gate: GateDescriptor; spec: ResolvedToolSpec | undefined } {
  const recorded = recordedToolCall(run, toolCall?.toolCallId);
  const codexMcpApproval =
    isCodex &&
    (request?._meta?.is_mcp_tool_approval === true ||
      request?.rawRequest?._meta?.is_mcp_tool_approval === true);
  const codexCommand =
    isCodex &&
    !codexMcpApproval &&
    toolCall?.kind === "execute" &&
    typeof toolCall?.rawInput?.command === "string" &&
    toolCall.rawInput.command
      ? toolCall.rawInput.command
      : undefined;
  const displayName = firstString([
    codexMcpApproval ? recorded?.name : undefined,
    codexCommand,
    recorded?.name,
    acpToolName(toolCall),
    toolCall?.title,
    toolCall?.kind,
  ]);
  const spec = displayName
    ? toolSpecsByName?.get(bareToolName(displayName))
    : undefined;
  const toolName = spec?.name ?? displayName;
  const specPermission = toolPermission(spec?.permission);
  // Codex MCP approval frames omit rawInput, so the matching tool_call event is the only source
  // for both the approval card and the stored-decision key. That event records the JSON-RPC
  // ENVELOPE, so it has to be unwrapped before anyone downstream reads it.
  const args =
    toolCall?.rawInput ??
    toolCall?.input ??
    (codexMcpApproval ? unwrapMcpEnvelope(recorded?.args) : undefined);
  const mcp = spec ? undefined : resolveMcpToolName(toolName, mcpPermissions);
  const gate: GateDescriptor = {
    executor: spec?.kind === "client" ? "client" : spec ? "relay" : "harness",
    toolName,
    specPermission,
    serverPermission: mcp ? mcpResolutionPermission(mcp) : undefined,
    readOnlyHint:
      typeof spec?.readOnly === "boolean" ? spec.readOnly : undefined,
    args,
    ...(mcp?.kind === "resolved"
      ? { mcpTool: { server: mcp.server, toolName: mcp.tool } }
      : {}),
  };
  return { gate, spec };
}

/** What a failed Pi gate lookup calls the thing it could not resolve, for the operator log. */
function piGateSubject(gate: PiGateEnvelope["gate"]): string {
  if (gate === "pi-builtin") return "builtin";
  if (gate === "pi-mcp-tool") return "MCP server";
  return "custom tool";
}

/** One configured server that could own a rendered tool name, with the table entry that
 *  decides for it — carried here because the scan already held it. */
interface McpToolNameCandidate {
  server: string;
  entry: McpServerPermissions;
  tool: string;
}

/**
 * Every configured server whose name could be the prefix of this rendered tool name.
 *
 * More than one is possible, and that is the whole difficulty. A harness renders
 * `<server><sep><tool>` with the same separator that may appear inside a server name, so
 * `mcp__acme__prod__delete` is `acme` calling `prod__delete` AND `acme__prod` calling `delete`,
 * and nothing in the string says which. The API does not prevent the pair either: `tool_prefix`
 * (`api/oss/src/core/gateways/mcps/service.py`) maps each name to itself, so `acme` and
 * `acme__prod` are distinct names and both register.
 *
 * This used to return the LONGEST match, on the reasoning that the longer name is the more
 * specific one. That is a guess, and it guesses in the permissive direction: with `acme` denying
 * `prod__delete` and `acme__prod` allowing `delete`, the longest match answers `allow` for a call
 * the operator denied (D2). So every candidate is returned and the caller refuses to choose.
 */
function mcpToolNameCandidates(
  toolName: string,
  separator: string,
  mcpPermissions: McpPermissionTable,
): McpToolNameCandidate[] {
  const candidates: McpToolNameCandidate[] = [];
  for (const [server, entry] of mcpPermissions) {
    const prefix = `${server}${separator}`;
    if (!toolName.startsWith(prefix)) continue;
    candidates.push({ server, entry, tool: toolName.slice(prefix.length) });
  }
  return candidates;
}

/** Why a rendered MCP tool name did or did not resolve, so a caller can log the difference. */
export type McpNameResolution =
  /** Not an MCP tool name at all; the caller's other ladders decide. */
  | { kind: "not-mcp" }
  /** Exactly one configured server claims it. */
  | { kind: "resolved"; server: string; tool: string; permission?: ToolPermission }
  /** MCP-shaped, but more than one configured server claims it (D2). */
  | { kind: "ambiguous"; servers: string[] }
  /** MCP-shaped, and no configured server claims it (D7). */
  | { kind: "unconfigured" };

/**
 * Resolve one harness-rendered MCP tool name against the run's configured servers.
 *
 * Codex renders `mcp.<server>.<tool>`; Claude renders `mcp__<server>__<tool>`. Both are the
 * harness's own spelling of an identity the runner already holds, which is why the Pi path stopped
 * reconstructing it and carries `mcpServer`/`mcpTool` in its gate envelope instead
 * (`pi-gate-envelope.ts`). The ACP harnesses give us no such field, so this is a parse, and a parse
 * that cannot be sure must say so rather than pick.
 */
export function resolveMcpToolName(
  toolName: string | undefined,
  mcpPermissions: McpPermissionTable,
): McpNameResolution {
  if (!toolName) return { kind: "not-mcp" };
  const candidates = toolName.startsWith("mcp.")
    ? mcpToolNameCandidates(toolName.slice("mcp.".length), ".", mcpPermissions)
    : toolName.startsWith("mcp__")
      ? mcpToolNameCandidates(toolName.slice("mcp__".length), "__", mcpPermissions)
      : undefined;
  if (candidates === undefined) return { kind: "not-mcp" };
  if (candidates.length === 0) return { kind: "unconfigured" };
  if (candidates.length > 1) {
    return { kind: "ambiguous", servers: candidates.map((c) => c.server) };
  }
  const [only] = candidates;
  return {
    kind: "resolved",
    server: only.server,
    tool: only.tool,
    permission: mcpToolPermission(only.entry, only.tool),
  };
}

/**
 * The MCP permission for one harness-rendered tool name, per tool where the author set one.
 *
 * Only reached for a tool with no resolved spec, which is exactly an external user MCP tool.
 *
 *  - AMBIGUOUS (D2): two configured servers both claim the name and they may disagree. Deferring
 *    would hand the call to the run's default permission, which is `allow_reads` out of the box —
 *    so the safe-looking "we could not tell" becomes `ask`, and under an authored `allow` becomes
 *    execution. The operator configured a policy for both candidates; running under neither is
 *    not an option this code gets to choose.
 *  - UNCONFIGURED (D7): the name is MCP-shaped and no configured server claims it. The runner is
 *    the only thing that puts `mcp__`/`mcp.` names in front of a model, so this is a tool the run
 *    advertised and then failed to recognize — a name the harness rewrote, most likely, since
 *    nothing constrains a display name to characters a harness leaves alone. Deferring makes that
 *    indistinguishable from a server with no policy at all, which is a real and deliberate case,
 *    and conflating the two is what lets an unrecognized name inherit a permissive default.
 *
 * `undefined` keeps exactly one meaning: this is not an MCP tool name, so the caller's existing
 * ladder (spec permission, rules, run default) decides as it always did. A CONFIGURED server that
 * simply has no permission set still reaches that ladder through `mcpToolPermission`, which is
 * deliberate and unchanged: it is how every configuration written before per-tool policy existed
 * keeps behaving as it did.
 */
function mcpResolutionPermission(
  resolution: McpNameResolution,
): ToolPermission | undefined {
  switch (resolution.kind) {
    case "not-mcp":
      return undefined;
    case "ambiguous":
    case "unconfigured":
      return "deny";
    case "resolved":
      return resolution.permission;
  }
}

function firstString(values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

function toolPermission(value: unknown): ToolPermission | undefined {
  return value === "allow" || value === "ask" || value === "deny"
    ? value
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function interactionEventId(id: string, toolCallId: unknown): string {
  return id || stringValue(toolCallId) || "";
}

function clientToolReply(
  verdict: Exclude<ClientToolVerdict, { kind: "pendingApproval" }>,
  availableReplies: string[],
): string {
  if (verdict.kind === "deny") {
    return availableReplies.find((r) => r === "reject") ?? "reject";
  }
  return availableReplies.find((r) => r === "once") ?? "once";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * One greppable line from a marker-resolution detail. Operator-facing.
 *
 * Only the fields that help someone answer "why did this call not run": the failure code, the
 * path the model named, and what is really under the import root. No file CONTENT, because this
 * goes to a log and the whole point of the import root is that its bytes are the user's.
 *
 * `available` lists TOP-LEVEL entries only, which is what `listImportRoot` returns. That is
 * enough for the common miss (a directory copied in, then referenced by the wrong path) and it
 * is NOT enough for a path that is wrong INSIDE a directory, e.g. the wrong case on a file name.
 * Recorded here rather than fixed, because deepening the listing is a bigger change than the
 * class it would serve.
 */
export function formatResolutionDetail(
  detail: Record<string, unknown>,
): string {
  const parts: string[] = [];
  if (typeof detail.code === "string") parts.push(`code=${detail.code}`);
  if (typeof detail.value_pointer === "string")
    parts.push(`at=${detail.value_pointer}`);
  if (Array.isArray(detail.available))
    parts.push(`available=[${detail.available.join(", ")}]`);
  return parts.length ? `(${parts.join(" ")})` : "";
}
