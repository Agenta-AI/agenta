/**
 * Raising one approval card from a runner-side seam.
 *
 * Two seams park a call for a human: the loopback MCP gate (`executable-tools.ts`) and the
 * gateway gate (`gateway-gate.ts`). What they do at the moment of parking is the same, and it
 * has to STAY the same, because the fields below are not presentation — the Vercel egress reads
 * them to build the tool part the frontend persists, and the next turn folds that part back into
 * the stored approval key.
 *
 * That contract is fragile in a specific way, which is the reason this lives in one place:
 * `_approval_tool_name` in `sdks/python/agenta/sdk/agents/adapters/vercel/stream.py` prefers
 * `resolvedName`, then a nested spec's `name`, then `name`, `title`, `kind`; `_tool_call_input`
 * prefers `rawInput`, then `input`. So `toolName` and `args` here must be the values the gate
 * KEYED ON, and anything a card wants to display instead belongs in `payloadExtras` or
 * `toolCallExtras` — never in a field on that list, and never under a nested object named
 * `spec`, `toolSpec`, `resolvedTool`, or `tool`, all of which the egress reads as a tool spec.
 *
 * Written down twice, this drifts the first time `stream.py` changes and only one copy is found.
 */
import type { AgentEvent } from "../../protocol.ts";
import type { ToolCallCorrelationIndex } from "./client-tools.ts";

export type EmitRun = { emitEvent: (event: AgentEvent) => void };

/**
 * The run surface a seam needs to park a call. `wasForceSettled` closes a race: once one call
 * pauses the turn, the runner closes every other open call as not executed, and a sibling whose
 * gate arrives just after that must not park. Parking it would seed a durable row for a call the
 * transcript already closed, and the turn would wait on that row forever. A seam that skips such
 * a call also marks the turn non-parkable: the harness still holds the call's request, and only
 * a cold continuation, which replays the closed call from the transcript, drops it.
 */
export type ParkRun = EmitRun & {
  wasForceSettled(toolCallId: string): boolean;
};

/** The pause-controller surface a seam needs (see `PendingApprovalPauseController`). */
export interface PauseLike {
  markPausedToolCall(toolCallId: string): void;
  pause(): void;
}

/** Seeds the durable interactions plane for a pending call (fire-and-forget). */
export type RecordPendingInteraction = (
  token: string,
  toolName: string | undefined,
  toolArgs: unknown,
  kind: "user_approval" | "client_tool",
  toolCallId?: string,
) => void;

export interface RaiseApprovalInput {
  run: ParkRun;
  pause: PauseLike;
  recordPendingInteraction: RecordPendingInteraction;
  /** Non-Pi harnesses: maps the call to the real ACP tool-call id the card attaches to. */
  toolCallIndex?: ToolCallCorrelationIndex;
  /** The interaction token the reply is matched by. */
  id: string;
  /** The channel-minted tool-call id, used when no correlation is available. */
  toolCallId: string;
  /** IDENTITY. The name the gate keyed on — never a display name. */
  toolName: string;
  /** IDENTITY. The arguments the gate keyed on — never a narrowed view of them. */
  args: unknown;
  /** Presentation-only fields merged into the interaction payload. */
  payloadExtras?: Record<string, unknown>;
  /** Presentation-only fields merged into the payload's `toolCall` object. */
  toolCallExtras?: Record<string, unknown>;
}

/**
 * Resolve the call's tool-call id and mark the call paused. Returns undefined, and marks
 * nothing, for a call the runner already closed as not executed (see `ParkRun`). Once marked,
 * a sibling call that pauses the turn no longer closes this one, so a seam that must wait for
 * something before it shows the card claims the call first and calls `emitApproval` after.
 */
export function claimApprovalCall(
  input: Pick<
    RaiseApprovalInput,
    "run" | "pause" | "toolCallIndex" | "toolCallId" | "toolName" | "args"
  >,
): string | undefined {
  const correlatedId =
    input.toolCallIndex?.lookup(
      input.toolName,
      input.args,
      input.toolCallId,
    ) ?? input.toolCallId;
  if (input.run.wasForceSettled(correlatedId)) return undefined;
  input.pause.markPausedToolCall(correlatedId);
  return correlatedId;
}

/**
 * Emit the approval card and seed the durable row for a call `claimApprovalCall` claimed.
 * `toolCallId` is the claimed (correlated) id.
 */
export function emitApproval(
  input: Omit<RaiseApprovalInput, "pause" | "toolCallIndex">,
): void {
  const {
    run,
    recordPendingInteraction,
    id,
    toolCallId,
    toolName,
    args,
    payloadExtras,
    toolCallExtras,
  } = input;
  run.emitEvent({
    type: "interaction_request",
    id,
    kind: "user_approval",
    payload: {
      toolCallId,
      ...payloadExtras,
      toolCall: {
        id: toolCallId,
        toolCallId,
        name: toolName,
        resolvedName: toolName,
        rawInput: args,
        input: args,
        kind: "execute",
        ...toolCallExtras,
      },
      availableReplies: ["once", "reject"],
    },
  });
  // The 5th argument keys the durable interaction row by the harness's tool-call id, so
  // server.ts can match an out-of-band approval reply by tool_call_id.
  recordPendingInteraction(id, toolName, args, "user_approval", toolCallId);
}

/**
 * Mark the call paused, emit the approval card, and seed the durable row. Returns false, and
 * raises nothing, for a call the runner already closed as not executed (see `ParkRun`).
 */
export function raiseApproval(input: RaiseApprovalInput): boolean {
  const toolCallId = claimApprovalCall(input);
  if (toolCallId === undefined) return false;
  emitApproval({ ...input, toolCallId });
  return true;
}
