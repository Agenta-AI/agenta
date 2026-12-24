// Canonical since the desktop re-plumb: the OSS copy is deleted and both apps import this.
// (Was a copy of web/oss/src/components/AgentChatSlice/assets/transcriptToMessages.ts.)
//
// Re-synced 2026-08-03 to full parity with the original: the approval-resume handling (pause
// folding, the resumed settle pass, tool-call dedup, re-raise under a new toolCallId) — without
// which a resumed turn replays as still parked and the reload keeps the approval dock up — and
// user-attachment parts + `filename` on file parts, without which a message that carried files
// replays as bare text.
//
// `attachmentContentUrl` is the package's own copy of the original's `attachmentMedia.ts`
// builder, on `@agenta/shared/api` rather than the OSS app layer.
import type {
    SessionInteractionRowState,
    SessionInteractionRowStates,
    SessionRecord,
} from "@agenta/entities/session"
import {getAgentaApiUrl} from "@agenta/shared/api"
import {CLIENT_TOOL_INTERACTION_ENDED_OUTPUT} from "@agenta/shared/clientTools"
import {projectIdAtom} from "@agenta/shared/state"
import type {UIMessage} from "ai"
import {getDefaultStore} from "jotai"

import {childUpdateOfRecord, type ChildUpdate} from "./childUpdate"

/**
 * Replay adapter — durable session-record `AgentEvent`s → v6 `UIMessage[]`.
 *
 * The runner persists each ACP `AgentEvent` as one record row (the backend's append-only
 * "records" log, formerly "transcripts"). The live path streams those same events as a Vercel
 * UI Message Stream (`sdk/agents/adapters/vercel/stream.py`) which `useChat` assembles into
 * `UIMessage[]`; this rebuilds the assembled messages directly so replayed history renders
 * identically to a turn this browser streamed live.
 *
 * Grouping: rows arrive ordered (uuid7 `id`). A contiguous run of non-user rows folds into
 * one assistant message; each user row opens a user message. Within an assistant message,
 * tool parts are keyed by `toolCallId` so a later `tool_result` settles the earlier
 * `tool_call`, and a `interaction_request` (permission) marks it awaiting approval.
 */

type Part = Record<string, unknown>

/** Content URL for one durable attachment. Mirrors the OSS original's `attachmentMedia.ts`. */
export function attachmentContentUrl(
    sessionId: string,
    attachmentId: string,
    projectId: string | null = getDefaultStore().get(projectIdAtom),
): string {
    const params = new URLSearchParams({session_id: sessionId})
    // Replay supplies the record's project so navigation cannot change the content scope.
    if (projectId) params.set("project_id", projectId)
    return `${getAgentaApiUrl()}/sessions/attachments/${encodeURIComponent(attachmentId)}/content?${params.toString()}`
}

// Mirrors services/runner/src/tracing/otel.ts; park sentinels report skipped or unobserved work, not final results.
export const DEFERRED_NOT_EXECUTED_PREFIX = "DEFERRED_NOT_EXECUTED"
export const APPROVED_EXECUTION_RESULT_UNKNOWN =
    "APPROVED_EXECUTION_RESULT_UNKNOWN: the approved call started but its result was not observed before the pause ended the turn; do not assume it failed and do not retry a side-effecting call."
export const APPROVED_EXECUTION_RESULT_UNKNOWN_PREFIX = APPROVED_EXECUTION_RESULT_UNKNOWN.slice(
    0,
    APPROVED_EXECUTION_RESULT_UNKNOWN.indexOf(":"),
)

/**
 * The fields a `mcp_server_failed` record contributes to its replayed part.
 *
 * Deliberately the same allow-list the live egress applies (`_mcp_server_failed_part`,
 * sdks/python/agenta/sdk/agents/adapters/vercel/stream.py), so a replayed turn and a streamed
 * one hand `readMcpServerNotice` the identical payload. A field added on one side and not the
 * other is silent, which is how `detail` — and with it the reconnect endpoint — was lost the
 * first time (OR85).
 */
const MCP_SERVER_FAILED_FIELDS = [
    "serverName",
    "reasonCode",
    "status",
    "message",
    "detail",
] as const

interface DraftMessage {
    displayContent?: string | null
    id: string
    role: "user" | "assistant"
    parts: Part[]
    /** Open streamed text/reasoning parts keyed by event id, for delta accumulation. */
    text: Map<string, Part>
    reasoning: Map<string, Part>
    /** The turn's observability trace id, if the durable record carries one (see below). */
    traceId?: string
    /** Every trace of the turn, oldest first: each resume after a pause has its own. */
    traceIds?: Set<string>
    /** Token/cost totals from the turn's persisted `usage` event, in the raw stream shape. */
    usage?: {input?: number; output?: number; total?: number; cost?: number}
    /** The turn's terminal `done` carried `stopReason:"paused"` — it ended mid-approval, not at a
     *  real boundary. Surfaced on the message so a cold reload's adoption heuristic can compare state. */
    paused?: boolean
    /** The turn paused for approval and then RESUMED to completion (a second, non-paused `done`). */
    resumed?: boolean
    /** A non-paused durable `done` closed this turn. */
    recordTerminal?: boolean
    /** The durable approval resumed under a separate execution; queue release follows this one. */
    approvalContinuation?: {
        sourceExecutionId: string
        executionId: string
        state: "running" | "done" | "error"
        approvalIds: string[]
    }
    /** Execution id of the paused approval turn, kept internal while replay associates its resume. */
    pausedExecutionId?: string
    /** The record's `turn_id`. Emitted on USER rows only, so a client can recognise its own send. */
    executionId?: string
    /** When the server saved a user row: the run it opens started then, before any agent output. */
    createdAt?: number
    /** The turn's persisted `error` event — replayed through the same `metadata.runError` channel
     *  the live stream stamps, so a failure renders as the error bubble, not as body text. */
    runError?: string
    /** That error's stable failure class (`error.code`), so a reload keeps the callout's action. */
    runErrorCode?: string
    /** The terminal `done` carried `stopReason:"cancelled"` — a user Stop, not a failure. */
    runStopped?: boolean
    /** A Steer cancelled the turn: the reader's next message replaced the run, not a Stop. */
    runInterrupted?: boolean
    /** A user row whose turn a child update started: the server part its record carries. */
    childUpdate?: ChildUpdate
}

interface TranscriptIndex {
    tools: Map<string, Part>
    approvals: Map<string, Part>
    /**
     * `tool_result` payloads whose `tool_call` has not been seen yet, by tool call id. Two record
     * writers can commit concurrently, so the durable log can store a result before its call. The
     * result waits here and settles the part when the call arrives.
     */
    pendingResults: Map<string, Record<string, unknown>>
    /** Tool calls a parked client tool or elicitation owns; their row state settles them. */
    interactive: Set<string>
}

const newTranscriptIndex = (): TranscriptIndex => ({
    tools: new Map(),
    approvals: new Map(),
    pendingResults: new Map(),
    interactive: new Set(),
})

/** Settle a tool part from its `tool_result` payload. */
function applyToolResult(part: Part, payload: Record<string, unknown>): void {
    if (payload.denied) {
        part.state = "output-denied"
    } else if (payload.isError) {
        part.state = "output-error"
        part.errorText =
            typeof payload.output === "string"
                ? payload.output
                : payload.output == null
                  ? ""
                  : String(payload.output)
    } else {
        part.state = "output-available"
        part.output = payload.data !== undefined ? payload.data : payload.output
    }
}

const OPEN_TOOL_STATES = new Set(["input-available", "input-streaming"])

/**
 * Close the tool parts a finished turn left open. A turn that ended (done or cancelled) runs no
 * more tools, so a part still waiting for input there lost its result and would show as running
 * forever. Parked client tools and elicitations are left alone: their interaction rows own them.
 */
function settleOpenToolParts(draft: DraftMessage, index: TranscriptIndex): void {
    for (const part of draft.parts) {
        const toolCallId = part.toolCallId
        if (typeof toolCallId !== "string" || !toolCallId) continue
        if (!OPEN_TOOL_STATES.has(part.state as string)) continue
        if (index.interactive.has(toolCallId)) continue
        part.state = "output-available"
    }
}

const roleOf = (sender?: string | null): "user" | "assistant" =>
    sender === "user" ? "user" : "assistant"

/**
 * Best-effort trace id for a replayed turn. The durable session records DON'T carry a trace link
 * today, so on reload the trace-hover actions stay dark (the id only exists on the live stream via
 * `message.metadata.traceId`). This reads the shapes the backend is most likely to add it in — a
 * `trace_id` column on the record row, a `trace_id`/`traceId` on the event payload, or a
 * `data-trace` part — so the moment the runner starts stamping one, replayed turns light up with
 * the SAME `metadata.traceId` `getMessageTraceId` already reads. A pure no-op until then.
 */
function extractTraceId(row: SessionRecord, p: Record<string, unknown>): string | undefined {
    const asStr = (v: unknown): string | undefined =>
        typeof v === "string" && v.trim() ? v : undefined

    const rowLike = row as {trace_id?: unknown; traceId?: unknown}
    const rowLevel = asStr(rowLike.trace_id) ?? asStr(rowLike.traceId)
    if (rowLevel) return rowLevel

    const payloadLevel = asStr(p.trace_id) ?? asStr(p.traceId)
    if (payloadLevel) return payloadLevel

    if (p.type === "data-trace") {
        const data = (p.data ?? {}) as {traceId?: unknown; url?: unknown}
        const fromData = asStr(data.traceId)
        if (fromData) return fromData
        const url = asStr(data.url)
        if (url) {
            const tail = url.split("?")[0].split("/").filter(Boolean).pop()
            if (tail) return tail
        }
    }
    return undefined
}

const newDraft = (id: string, role: "user" | "assistant"): DraftMessage => ({
    id,
    role,
    parts: [],
    text: new Map(),
    reasoning: new Map(),
})

const pendingApprovalIds = (draft: DraftMessage): string[] =>
    draft.parts.flatMap((part) => {
        const approval = part.approval as {id?: unknown} | undefined
        return part.state === "approval-requested" && typeof approval?.id === "string"
            ? [approval.id]
            : []
    })

const toolPartType = (name?: string | null): string => (name ? `tool-${name}` : "dynamic-tool")

/** Envelope keys an MCP-style `tool_call` record wraps its real arguments in. */
const TOOL_ARGUMENT_ENVELOPE_KEYS = new Set([
    "tool",
    "server",
    "name",
    "toolName",
    "serverName",
    "tool_name",
    "server_name",
])

/** Whether args say anything; Python truthiness, as stream.py's `elif real_input` reads them. */
function hasArguments(input: unknown): boolean {
    if (input == null || input === "" || input === false || input === 0) return false
    if (Array.isArray(input)) return input.length > 0
    if (typeof input === "object") return Object.keys(input).length > 0
    return true
}

/**
 * Unwrap a `{tool, server, arguments}` record wrapper to the bare arguments. Card bodies read their
 * fields at the top level (`input.workflow_revision`), and the live stream hands them the ACP
 * `rawInput`, which is already bare — only the durable record carries the wrapper, so without this
 * a replayed call drops to the raw-JSON fallback the same call renders a card for live.
 * Unwraps only when every sibling of `arguments` is a string-valued envelope key, so a tool whose
 * real input carries its own `arguments` field passes through untouched.
 */
function unwrapToolArguments(input: unknown): unknown {
    if (!input || typeof input !== "object" || Array.isArray(input)) return input
    const wrapper = input as Record<string, unknown>
    const args = wrapper.arguments
    if (!args || typeof args !== "object" || Array.isArray(args)) return input
    const siblings = Object.keys(wrapper).filter((key) => key !== "arguments")
    if (siblings.length === 0) return input
    const isEnvelope = siblings.every(
        (key) => TOOL_ARGUMENT_ENVELOPE_KEYS.has(key) && typeof wrapper[key] === "string",
    )
    return isEnvelope ? args : input
}

/** Keys an ACP tool call can carry its resolved agenta tool spec under (`_tool_spec_of`). */
const TOOL_SPEC_KEYS = ["spec", "toolSpec", "resolvedTool", "tool"] as const

/**
 * The gated tool's name, in the live egress's order (`_approval_tool_name`, stream.py:817-833):
 * the STABLE `resolvedName` the runner stamps on the gate first — it is the runner's own
 * `gate.toolName` (acp-interactions.ts:243), the name the permission gate matches on — then the
 * resolved spec's canonical `name`, and only then the ACP display fields, which drift.
 * The durable `tool_call` row carries the harness-wrapped name instead
 * (`mcp.agenta-tools.commit_revision`), so reading it here labelled a replayed gate
 * "Mcp.agenta tools.commit revision" and keyed its "always allow" grant off that string.
 */
function approvalToolName(toolCall: Record<string, unknown>): string | undefined {
    const spec = TOOL_SPEC_KEYS.map((key) => toolCall[key]).find(
        (value): value is Record<string, unknown> =>
            Boolean(value) && typeof value === "object" && !Array.isArray(value),
    )
    const candidates = [
        toolCall.resolvedName,
        spec?.name,
        toolCall.name,
        toolCall.title,
        toolCall.kind,
    ]
    return candidates.find((value): value is string => typeof value === "string" && value !== "")
}

const isRunnerSentinelError = (part: Part): boolean => {
    const errorText = typeof part.errorText === "string" ? part.errorText : ""
    return (
        errorText.startsWith(DEFERRED_NOT_EXECUTED_PREFIX) ||
        // Prefix, not equality: the code is the contract and the explanation after the colon
        // is prose. `toolSummary` and the desktop's ToolActivity already match this way, so an
        // exact compare here is the odd one out and would silently stop reopening the approval
        // gate if the runner ever appended context.
        errorText.startsWith(APPROVED_EXECUTION_RESULT_UNKNOWN_PREFIX)
    )
}

function settleClientToolPart(part: Part, row: SessionInteractionRowState): boolean {
    if (part.state !== "input-available") return false

    if (row.resolution) {
        if (row.resolution.outcome === "error") {
            const error = row.resolution.error
            part.state = "output-error"
            part.errorText =
                typeof error === "string" && error ? error : "The request ended without a result."
        } else {
            const output = row.resolution.output
            part.state = "output-available"
            part.output =
                typeof output === "object" && output !== null && !Array.isArray(output)
                    ? output
                    : {...CLIENT_TOOL_INTERACTION_ENDED_OUTPUT}
        }
        return true
    }

    if (row.status === "cancelled" || row.status === "responded" || row.status === "resolved") {
        part.state = "output-available"
        part.output = {...CLIENT_TOOL_INTERACTION_ENDED_OUTPUT}
        return true
    }
    return false
}

/** The stored answer in each known form: `approved` (chat, widget, channels), `verdict` (runner), `outcome` (old rows). */
function approvedOf(resolution: SessionInteractionRowState["resolution"]): boolean | undefined {
    const word = resolution?.verdict ?? resolution?.outcome
    if (word !== undefined) return word === "approved" || (word === "denied" ? false : undefined)
    return typeof resolution?.approved === "boolean" ? resolution.approved : undefined
}

/**
 * An approval gate whose row is terminal. Approval rows always recorded their outcome correctly,
 * so they are trustworthy here. A verdict replays the real answer. A swept row proves only that
 * the gate died unanswered — and that the gated tool never ran — so it settles denied rather than
 * claiming an approval nobody gave. Either way the gate stops reading as still awaiting the user:
 * a dead gate left `approval-requested` holds the message queue forever once the scans that read
 * it cover the whole transcript.
 */
function settleApprovalPart(part: Part, row: SessionInteractionRowState): boolean {
    if (part.state !== "approval-requested") return false

    const approved = approvedOf(row.resolution)
    if (approved !== undefined) {
        part.state = "approval-responded"
        part.approval = {id: row.token, approved}
        return true
    }
    if (row.status === "cancelled") {
        part.state = "output-denied"
        return true
    }
    if (row.status === "responded" || row.status === "resolved") {
        part.state = "approval-responded"
        return true
    }
    return false
}

function applyInteractionRowStates(
    index: TranscriptIndex,
    interactionRowStates: SessionInteractionRowStates | undefined,
): boolean {
    if (!interactionRowStates || interactionRowStates.size === 0) return false
    let changed = false
    for (const row of interactionRowStates.values()) {
        // Token equality supports rows written before the runner stamped the tool-call id; an
        // approval gate is also indexed under its interaction id, which IS the row token.
        const toolCallId = row.toolCallId ?? row.token
        const part = index.tools.get(toolCallId) ?? index.approvals.get(row.token)
        if (!part) continue

        if (row.kind === "user_approval") changed = settleApprovalPart(part, row) || changed
        else if (row.kind === "client_tool" || row.kind === "user_input")
            changed = settleClientToolPart(part, row) || changed
    }
    return changed
}

/**
 * A gate the runner never saved a row for, in a paused turn that a later user turn followed. That
 * later turn's start cancels every older unanswered row, so a saved gate there would replay as a
 * cancelled row. With no row nothing cancels it, and left `approval-requested` it stays docked
 * above the composer for good. It settles the way a cancelled row does. An empty map (a session
 * with no rows, or a failed rows read) settles it too: no row stays pending past a later user
 * turn, so the read has nothing to add. Only a row read as pending keeps its gate open.
 */
function settleLostApprovals(drafts: DraftMessage[], rowStates: SessionInteractionRowStates) {
    const saved = new Set<string>()
    for (const row of rowStates.values()) {
        saved.add(row.token)
        if (row.toolCallId) saved.add(row.toolCallId)
    }
    let laterUserTurn = false
    for (let i = drafts.length - 1; i >= 0; i--) {
        const draft = drafts[i]
        if (draft.role === "user") laterUserTurn = true
        if (!laterUserTurn || !draft.paused) continue
        for (const part of draft.parts) {
            const approvalId = (part.approval as {id?: unknown} | undefined)?.id
            if (
                part.state === "approval-requested" &&
                !saved.has(approvalId as string) &&
                !saved.has(part.toolCallId as string)
            )
                part.state = "output-denied"
        }
    }
}

/** Apply row lifecycle changes to an already-rendered transcript without waiting for a record. */
export function reconcileInteractionRowStates(
    messages: UIMessage[],
    interactionRowStates: SessionInteractionRowStates | undefined,
): UIMessage[] {
    if (!interactionRowStates || interactionRowStates.size === 0) return messages

    const cloned = messages.map((message) => ({
        ...message,
        parts: message.parts.map((part) => ({...part})) as UIMessage["parts"],
    }))
    const index = newTranscriptIndex()
    for (const message of cloned) {
        for (const rawPart of message.parts) {
            const part = rawPart as Part
            const toolCallId = part.toolCallId
            if (typeof toolCallId === "string" && toolCallId) index.tools.set(toolCallId, part)
            const approval = part.approval as {id?: unknown} | undefined
            if (typeof approval?.id === "string" && approval.id) {
                index.approvals.set(approval.id, part)
            }
        }
    }

    return applyInteractionRowStates(index, interactionRowStates) ? cloned : messages
}

/**
 * Replay a parked CLIENT TOOL (`interaction_request` `kind: "client_tool"`): its unsettled tool
 * part plus the sibling `data-render` part that carries `render.kind` — the ONLY thing that tells
 * the client-tool registry which widget to dispatch (strict AI SDK tool chunks can't carry it
 * inline, so the live egress emits the same sibling part). Without it a replayed elicitation
 * resolves to no widget and the fallback settles it as "not handled by this client".
 */
function replayClientTool(
    draft: DraftMessage,
    payload: Record<string, unknown>,
    index: TranscriptIndex,
    str: (v: unknown) => string,
): void {
    const reqPayload = (payload.payload ?? {}) as Record<string, unknown>
    const toolCall = (reqPayload.toolCall ?? {}) as Record<string, unknown>
    const toolCallId = str(
        reqPayload.toolCallId ?? toolCall.id ?? toolCall.toolCallId ?? payload.id,
    )
    if (!toolCallId) return
    index.interactive.add(toolCallId)
    const toolName = str(reqPayload.toolName ?? toolCall.name ?? toolCall.title)
    const input = unwrapToolArguments(reqPayload.input ?? toolCall.rawInput ?? toolCall.input)
    let part = index.tools.get(toolCallId)
    if (!part) {
        // The runner parked without first surfacing the tool call — synthesize one.
        part = {
            type: toolPartType(toolName),
            toolCallId,
            state: "input-available",
            input,
        }
        draft.parts.push(part)
        index.tools.set(toolCallId, part)
    } else {
        if (toolName) {
            if (part.type === "dynamic-tool") part.toolName = toolName
            else part.type = toolPartType(toolName)
        }
        if (input !== undefined) part.input = input
    }
    const render = reqPayload.render
    if (render && typeof render === "object" && !Array.isArray(render)) {
        draft.parts.push({type: "data-render", data: {toolCallId, render}})
    }
}

/** Apply one transcript event's payload onto the current assistant/user draft message. */
function applyEvent(
    draft: DraftMessage,
    payload: Record<string, unknown>,
    index: TranscriptIndex,
    sessionId: string,
    projectId: string,
): void {
    const type = payload.type as string | undefined
    const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v))

    switch (type) {
        case "message": {
            if (payload.display_content === null || typeof payload.display_content === "string") {
                draft.displayContent = payload.display_content
            }
            draft.parts.push({type: "text", text: str(payload.text)})
            const attachments = Array.isArray(payload.attachments) ? payload.attachments : []
            for (const raw of attachments) {
                if (!raw || typeof raw !== "object") continue
                const attachment = raw as Record<string, unknown>
                const attachmentId = str(attachment.attachmentId)
                if (!attachmentId) continue
                draft.parts.push({
                    type: "file",
                    url: attachmentContentUrl(sessionId, attachmentId, projectId),
                    mediaType: str(attachment.mediaType) || "application/octet-stream",
                    filename: str(attachment.filename) || undefined,
                    providerMetadata: {
                        agenta: {
                            attachmentId,
                            size: typeof attachment.size === "number" ? attachment.size : undefined,
                        },
                    },
                })
            }
            return
        }
        case "message_start": {
            const part: Part = {type: "text", text: ""}
            draft.parts.push(part)
            draft.text.set(str(payload.id), part)
            return
        }
        case "message_delta": {
            const part = draft.text.get(str(payload.id))
            if (part) part.text = str(part.text) + str(payload.delta)
            return
        }
        case "thought": {
            draft.parts.push({type: "reasoning", text: str(payload.text)})
            return
        }
        case "thought_start": {
            const part: Part = {type: "reasoning", text: ""}
            draft.parts.push(part)
            draft.reasoning.set(str(payload.id), part)
            return
        }
        case "thought_delta": {
            const part = draft.reasoning.get(str(payload.id))
            if (part) part.text = str(part.text) + str(payload.delta)
            return
        }
        case "tool_call": {
            const toolCallId = str(payload.id)
            const existing = index.tools.get(toolCallId)
            if (existing) {
                // A resume re-emits the approved call with the same toolCallId. Update the existing
                // part (kept across the pause boundary) in place instead of rendering a duplicate;
                // its tool_result then settles that one part to a single ✓.
                if (payload.input !== undefined) existing.input = unwrapToolArguments(payload.input)
                return
            }
            const part: Part = {
                type: toolPartType(payload.name as string),
                toolCallId,
                state: "input-available",
                input: unwrapToolArguments(payload.input),
            }
            draft.parts.push(part)
            index.tools.set(toolCallId, part)
            // Its result was stored first: settle the part with it now.
            const earlyResult = index.pendingResults.get(toolCallId)
            if (earlyResult) {
                index.pendingResults.delete(toolCallId)
                applyToolResult(part, earlyResult)
            }
            return
        }
        case "tool_result": {
            const toolCallId = str(payload.id)
            const part = index.tools.get(toolCallId)
            if (!part) {
                // The log stored this result before its call. Keep it for the call.
                if (toolCallId) index.pendingResults.set(toolCallId, payload)
                return
            }
            applyToolResult(part, payload)
            return
        }
        case "interaction_request": {
            // Two kinds replay: `user_approval` (the Approve/Deny gate, below) and `client_tool`
            // (a parked browser-fulfilled call). `user_input` is left to its tool_call/result parts.
            if (payload.kind === "client_tool") {
                replayClientTool(draft, payload, index, str)
                return
            }
            if (payload.kind === "user_input") {
                const reqPayload = (payload.payload ?? {}) as Record<string, unknown>
                const toolCall = (reqPayload.toolCall ?? {}) as Record<string, unknown>
                const toolCallId = str(
                    reqPayload.toolCallId ?? toolCall.id ?? toolCall.toolCallId ?? payload.id,
                )
                if (toolCallId) index.interactive.add(toolCallId)
                return
            }
            if (payload.kind !== "user_approval") return
            const reqPayload = (payload.payload ?? {}) as Record<string, unknown>
            const toolCall = (reqPayload.toolCall ?? {}) as Record<string, unknown>
            const toolCallId = str(
                reqPayload.toolCallId ?? toolCall.id ?? toolCall.toolCallId ?? payload.id,
            )
            const toolName = approvalToolName(toolCall)
            const gateInput = unwrapToolArguments(toolCall.rawInput ?? toolCall.input)
            let part = index.tools.get(toolCallId)
            if (!part) {
                // The runner parked without first surfacing the tool call — synthesize one.
                part = {
                    type: toolPartType(toolName),
                    toolCallId,
                    state: "input-available",
                    input: gateInput,
                }
                draft.parts.push(part)
                index.tools.set(toolCallId, part)
            } else {
                // Live re-stamps an already-surfaced call with the gate's resolved name
                // (stream.py:711-726), so the card never shows the durable row's harness-wrapped
                // name. Rename here too, or the same gate replays under a different name than it
                // streamed — and `useAlwaysAllowTool` keys the grant off that name verbatim.
                if (toolName) {
                    if (part.type === "dynamic-tool") part.toolName = toolName
                    else part.type = toolPartType(toolName)
                }
                // Live re-sends the gate's args too: a call announced before its args has `{}`.
                if (hasArguments(gateInput)) part.input = gateInput
            }
            index.approvals.set(str(payload.id), part)
            const canRequestApproval =
                part.state === "input-available" ||
                (part.state === "output-error" && isRunnerSentinelError(part))
            if (canRequestApproval) {
                delete part.errorText
                delete part.output
                part.state = "approval-requested"
                part.approval = {id: str(payload.id)}
            }
            // Mirrors the live egress's sibling data part, so a reloaded transcript renders the
            // same card. `tool-approval-request` is a strict object and cannot carry this.
            if (reqPayload.manifest !== undefined) {
                draft.parts.push({
                    type: "data-approval-manifest",
                    id: toolCallId,
                    data: {
                        toolCallId,
                        approvalId: str(payload.id),
                        manifest: reqPayload.manifest,
                    },
                })
            }
            // The server preview of an agent write rides the same event: the card shows its old
            // and new values from the records the durable send path renders.
            if (reqPayload.preview !== undefined) {
                draft.parts.push({
                    type: "data-approval-preview",
                    id: `${toolCallId}:preview`,
                    data: {toolCallId, approvalId: str(payload.id), preview: reqPayload.preview},
                })
            }
            // A gateway `run_tool` gate's integration, configured tool key and account, as the
            // live egress sends them (stream.py `data-approval-gateway-tool`): the card's grant
            // writes that entry's policy under that key. The runner names the key `tool`.
            if (typeof reqPayload.integration === "string" && typeof reqPayload.tool === "string") {
                draft.parts.push({
                    type: "data-approval-gateway-tool",
                    id: `${toolCallId}:gateway-tool`,
                    data: {
                        toolCallId,
                        approvalId: str(payload.id),
                        gatewayTool: {
                            integration: reqPayload.integration,
                            toolKey: reqPayload.tool,
                            ...(typeof reqPayload.account === "string"
                                ? {account: reqPayload.account}
                                : {}),
                        },
                    },
                })
            }
            // A user MCP tool's server and the tool name that server advertises, as the live
            // egress sends them (stream.py `data-approval-mcp-tool`): the card's grant writes that
            // server's per-tool policy under that name.
            if (
                typeof reqPayload.mcpServer === "string" &&
                typeof reqPayload.mcpToolName === "string"
            ) {
                draft.parts.push({
                    type: "data-approval-mcp-tool",
                    id: `${toolCallId}:mcp-tool`,
                    data: {
                        toolCallId,
                        approvalId: str(payload.id),
                        mcpTool: {server: reqPayload.mcpServer, toolName: reqPayload.mcpToolName},
                    },
                })
            }
            return
        }
        case "interaction_response": {
            if (payload.kind !== "user_approval") return
            const responsePayload = (payload.payload ?? {}) as Record<string, unknown>
            const responseId = str(payload.id)
            const toolCallId = str(responsePayload.toolCallId)
            // A cold resume re-raises the approved call under a NEW toolCallId, so the interaction
            // id (identical on request and response by contract) is the reliable key to the gate.
            const part =
                index.approvals.get(responseId) ??
                (toolCallId ? index.tools.get(toolCallId) : undefined)
            if (!part || typeof responsePayload.approved !== "boolean") return
            if (part.state === "approval-requested") {
                part.state = "approval-responded"
                part.approval = {id: responseId, approved: responsePayload.approved}
            }
            if (!toolCallId || toolCallId === str(part.toolCallId)) return
            // Re-raised under a new id: point that id at the gated part and fold in the duplicate
            // it created — an executed result supersedes the approval-responded state.
            const duplicate = index.tools.get(toolCallId)
            index.tools.set(toolCallId, part)
            // The server knows the run by this id (a started session names it), as the live stream does.
            part.toolCallId = toolCallId
            if (!duplicate || duplicate === part) return
            const at = draft.parts.indexOf(duplicate)
            if (at >= 0) draft.parts.splice(at, 1)
            if (duplicate.input !== undefined) part.input = duplicate.input
            if (typeof duplicate.state === "string" && duplicate.state.startsWith("output-")) {
                part.state = duplicate.state
                if (duplicate.output !== undefined) part.output = duplicate.output
                if (duplicate.errorText !== undefined) part.errorText = duplicate.errorText
            }
            return
        }
        case "file": {
            draft.parts.push({
                type: "file",
                url: str(payload.url),
                mediaType: str(payload.mediaType),
                filename: str(payload.filename) || undefined,
            })
            return
        }
        case "mcp_server_failed": {
            // A configured MCP server that failed its handshake. The live stream projects the
            // same runner event as a `data-mcp-server-failed` part
            // (`_mcp_server_failed_part`, sdks/python/agenta/sdk/agents/adapters/vercel/stream.py)
            // and the chat reads it from there (`model/mcpServerNotice.ts`). Replay must rebuild
            // that part or the notice survives only until the durable log overtakes the live
            // messages: `adoptServerTranscript` (hooks/useAgentConversation.ts) replaces the
            // streamed transcript with this one as soon as the record watermark moves, which on a
            // settled turn is seconds. Dropping it there also un-suppresses the harness's own
            // "No such tool available" card, so the reader of a disconnected connection's turn is
            // left with the one wording that says nothing about authorization and offers nothing
            // to do (UI QA round 4, D2).
            const notice: Part = {}
            for (const key of MCP_SERVER_FAILED_FIELDS) {
                if (payload[key] !== undefined && payload[key] !== null) notice[key] = payload[key]
            }
            if (typeof notice.serverName === "string" && notice.serverName.trim()) {
                draft.parts.push({type: "data-mcp-server-failed", data: notice})
            }
            return
        }
        case "error": {
            // Stamp the run failure, don't push it as text: a replayed error must render through
            // the same red bubble as a live one. First non-empty wins — a cascading later error
            // must not mask the root cause.
            const message = str(payload.message).trim()
            if (message && !draft.runError) {
                draft.runError = message
                // Code rides the same event; an older runner omits it (protocol.ts `error.code`).
                if (typeof payload.code === "string" && payload.code.trim())
                    draft.runErrorCode = payload.code
            }
            return
        }
        case "usage": {
            // No renderable part, but the token/cost totals feed the turn's metrics bar. The
            // runner may persist a partial `usage_update` then a final full-split `usage`; merge
            // field-by-field so the last defined value wins (final setUsage carries input/output).
            const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined)
            const next = draft.usage ?? {}
            const input = num(payload.input)
            const output = num(payload.output)
            const total = num(payload.total)
            const cost = num(payload.cost)
            if (input !== undefined) next.input = input
            if (output !== undefined) next.output = output
            if (total !== undefined) next.total = total
            if (cost !== undefined) next.cost = cost
            draft.usage = next
            return
        }
        // done / data carry no renderable message part — drop.
        default:
            return
    }
}

export interface TranscriptToMessagesOptions {
    /** Row lifecycle settles replayed interactions; omit it to preserve record-only replay. */
    interactionRowStates?: SessionInteractionRowStates
}

/**
 * Convert a session's ordered transcript rows into v6 `UIMessage[]`. Returns `null` when
 * there is nothing renderable (empty transcript or only metadata events) so the caller can
 * fall back to local history.
 */
export function transcriptToMessages(
    records: SessionRecord[],
    options?: TranscriptToMessagesOptions,
): UIMessage[] | null {
    const drafts: DraftMessage[] = []
    let current: DraftMessage | null = null
    let latestPaused: DraftMessage | null = null
    const draftsByExecution = new Map<
        string,
        {user?: DraftMessage; assistant?: DraftMessage; hasUser: boolean}
    >()
    // Paused resumes close the draft, but later answers and results still target its tool part.
    const index = newTranscriptIndex()

    for (const row of records) {
        const payload = row.payload
        if (!payload || typeof payload !== "object") continue
        const p = payload as Record<string, unknown>
        const executionId = row.turn_id ?? undefined
        // Speculative trace link (no-op until the backend stamps one) — the id can ride the `done`
        // row too, so read it before the turn closes.
        const traceId = extractTraceId(row, p)
        // `done` terminates a turn. Records are runner-output-only (no user rows), so without
        // this every turn folds into one assistant bubble; closing the draft here starts a
        // fresh message per turn.
        if (row.session_update === "done" || p.type === "done") {
            const target: DraftMessage | null =
                (executionId ? draftsByExecution.get(executionId)?.assistant : undefined) ?? current
            // Last-wins: a paused turn folds into its resume (below), and that turn has two `done`s
            // with two traceIds — prefer the RESUME trace, where the approved tool actually executed.
            // A normal turn has a single `done`, so this is unchanged for it.
            if (target && traceId) {
                target.traceId = traceId
                target.traceIds = (target.traceIds ?? new Set()).add(traceId)
            }
            if (target && p.stopReason === "paused") {
                // Paused mid-approval: the resume turn's records (the re-emitted call, its result,
                // the follow-up text) belong to the SAME assistant turn the user saw live, so keep
                // the draft OPEN and let them fold into it instead of splitting into a dangling
                // "awaiting approval" bubble + a resumed bubble. A paused turn blocks the session,
                // so it's always followed by its own resume or is the last (abandoned) turn. Mark it
                // paused for the adoption heuristic; the normal `done` below clears it on resume.
                target.paused = true
                target.pausedExecutionId = executionId
                latestPaused = target
                continue
            }
            if (p.stopReason === "cancelled") {
                // A cancelled continuation is still a TERMINAL record for that execution. Settle it
                // here too, or the durable-continuation hold waits for a `done` that never comes.
                if (
                    target?.approvalContinuation &&
                    target.approvalContinuation.executionId === executionId
                ) {
                    target.approvalContinuation.state = "done"
                }
                // Keep a carrier so a content-free cancellation still says how it ended. A Steer's
                // cancel is the reader's next message replacing the run: Interrupted, not Stopped.
                if (!current || current.role !== "assistant") {
                    current = newDraft(row.id, "assistant")
                    drafts.push(current)
                }
                if (p.cancelledBy === "steer") current.runInterrupted = true
                else current.runStopped = true
                current.paused = false
                for (const part of current.parts) {
                    if (part.state === "approval-requested") part.state = "output-denied"
                }
                current = null
                continue
            }
            // A resumed-then-completed turn is no longer paused.
            if (
                target?.approvalContinuation &&
                target.approvalContinuation.executionId === executionId
            ) {
                target.approvalContinuation.state = "done"
            }
            if (target?.paused) target.resumed = true
            if (target) {
                target.paused = false
                target.recordTerminal = true
            }
            if (latestPaused === target) latestPaused = null
            if (current === target) current = null
            continue
        }
        const role = roleOf(row.sender)
        if (executionId) {
            let execution = draftsByExecution.get(executionId)
            if (!execution) {
                execution = {hasUser: false}
                draftsByExecution.set(executionId, execution)
            }
            if (role === "user") execution.hasUser = true
            current = execution[role] ?? null
            if (!current && role === "assistant" && latestPaused && !execution.hasUser) {
                current = latestPaused
                execution.assistant = current
                if (
                    latestPaused.pausedExecutionId &&
                    latestPaused.pausedExecutionId !== executionId
                ) {
                    latestPaused.approvalContinuation = {
                        sourceExecutionId: latestPaused.pausedExecutionId,
                        executionId,
                        state: "running",
                        approvalIds: pendingApprovalIds(latestPaused),
                    }
                }
            }
            if (!current) {
                current = newDraft(row.id, role)
                current.executionId = executionId
                execution[role] = current
                drafts.push(current)
            }
        } else if (!current || current.role !== role) {
            current = newDraft(row.id, role)
            drafts.push(current)
        }
        if (role === "user" && current.createdAt === undefined && row.created_at) {
            const at = Date.parse(row.created_at)
            if (Number.isFinite(at)) current.createdAt = at
        }
        if (traceId && !current.traceId) current.traceId = traceId
        if (role === "user") {
            const childUpdate = childUpdateOfRecord(row)
            if (childUpdate) current.childUpdate = childUpdate
        }
        applyEvent(current, p, index, row.session_id, row.project_id)
        if (
            p.type === "error" &&
            current.approvalContinuation &&
            current.approvalContinuation.executionId === executionId
        ) {
            current.approvalContinuation.state = "error"
        }
    }

    // Recorded results win; otherwise saved answers, neutral terminal state, then pending.
    applyInteractionRowStates(index, options?.interactionRowStates)
    if (options?.interactionRowStates) settleLostApprovals(drafts, options.interactionRowStates)

    // A finished turn (done, not paused, or cancelled) runs no more tools.
    for (const d of drafts) {
        if (d.paused || !(d.recordTerminal || d.runStopped || d.runInterrupted)) continue
        settleOpenToolParts(d, index)
    }

    // A resumed turn's remaining approval gate was answered even when its response row is absent.
    // A continuation turn proves the same thing: the runner emits no records under its new
    // execution before the durable answer owns it, so an observer retires the card on the first
    // continuation frame instead of waiting for that optional event or `done`.
    for (const d of drafts) {
        if (!d.resumed && !d.approvalContinuation) continue
        const continuationApprovalIds = d.approvalContinuation
            ? new Set(d.approvalContinuation.approvalIds)
            : null
        for (const part of d.parts) {
            const approval = part.approval as {id?: unknown} | undefined
            if (
                part.state === "approval-requested" &&
                (!continuationApprovalIds ||
                    (typeof approval?.id === "string" && continuationApprovalIds.has(approval.id)))
            ) {
                part.state = "approval-responded"
            }
        }
    }

    const messages = drafts
        // A turn whose only content was the failure has no parts — keep it, or the error vanishes.
        .filter((d) => d.parts.length > 0 || d.runError || d.runStopped || d.runInterrupted)
        .map((d) => {
            // `getMessageTraceId`/`getMessageUsage` read exactly these, so the hover trace actions
            // and metrics bar light up on reload. traceId stays absent until the backend stamps one;
            // usage is present whenever the turn persisted a `usage` event.
            const metadata: Record<string, unknown> = {}
            if (d.displayContent !== undefined) metadata.display_content = d.displayContent
            if (d.traceId) metadata.traceId = d.traceId
            if (d.traceIds && d.traceIds.size > 1) metadata.traceIds = [...d.traceIds]
            if (d.usage) metadata.usage = d.usage
            if (d.paused) metadata.paused = true
            if (d.runStopped) metadata.runStopped = true
            if (d.runInterrupted) metadata.runInterrupted = true
            if (d.recordTerminal) metadata.recordTerminal = true
            if (d.approvalContinuation) metadata.approvalContinuation = d.approvalContinuation
            // User rows only: an assistant `turnId` is the live stream's Stop guard, and minting
            // one here from records would change what `latestTurnId` reports.
            if (d.role === "user" && d.executionId) metadata.turnId = d.executionId
            if (d.role === "user" && d.createdAt !== undefined) metadata.createdAt = d.createdAt
            if (d.role === "user" && d.childUpdate) metadata.childUpdate = d.childUpdate
            if (d.runError && !d.runStopped && !d.runInterrupted)
                metadata.runError = {
                    message: d.runError,
                    ...(d.runErrorCode ? {code: d.runErrorCode} : {}),
                }
            return {
                id: d.id,
                role: d.role,
                parts: d.parts,
                ...(Object.keys(metadata).length > 0 ? {metadata} : {}),
            } as unknown as UIMessage
        })

    return messages.length > 0 ? messages : null
}
