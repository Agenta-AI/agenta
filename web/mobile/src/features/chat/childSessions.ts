import {
    CHILD_UPDATE_STATUSES,
    type ChildUpdateStatus,
    getMessageChildUpdate,
} from "@agenta/chat/assets"
import {isToolPart, partToolName} from "@agenta/chat/model"
import type {ChildSessionState} from "@agenta/chat/transcript"
import type {SessionInteraction, SessionStream} from "@agenta/entities/session"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import type {ToolUIPart, UIMessage} from "ai"

/**
 * One `start_session` call of the chat: with a result, or still waiting for it
 * (`pending`). A start writes its session row before it waits for the child's first update, so a
 * waiting call can already match its session.
 */
export interface ChildSessionCall {
    toolCallId: string
    /** The agent the call names: a slug or an id, as the agent wrote it. */
    agentRef: string | null
    /** The call answered an error: its session, if one was made, never ran a turn. */
    failed?: true
    /** The call has no result yet: the start may still wait for the child (up to `wait_ms`). */
    pending?: true
}

/** What the chat's messages say about the sessions it started. */
export interface ChildSessionFacts {
    calls: ChildSessionCall[]
    /** The last child update of each child session, by session id. */
    updates: Record<string, ChildUpdateStatus>
}

/** A child session's last known state. */
export type ChildSessionStatus = ChildUpdateStatus

/** A `start_session` call matched to the session it created. */
export interface MatchedChildSession {
    toolCallId: string
    agentRef: string | null
    session: SessionStream
    status: ChildSessionStatus
}

/**
 * A child turn as a session tool's result reports it (`start_session` and `wait_for_sessions`
 * read the child's update inside the call, so no child update row reaches the chat then): the
 * marked header names the child session, its first line names the status. The activity rows read
 * the same header for the agent name.
 */
const CHILD_TURN_RESULT = /^\[Update from child session ([\w-]+)[^\n]*\]\nstatus: (\w+)/gm
/** The child's own text sits in these fields; a header quoted there is data, not a result. */
const CHILD_TEXT_FIELDS = /<(last_message|error\.message)>[\s\S]*?<\/\1>/g
/** The session tools whose result reports the child turn they waited for. */
const CHILD_TURN_TOOLS = new Set(["start_session", "send_session_message", "wait_for_sessions"])

const outputText = (output: unknown): string => {
    if (typeof output === "string") return output
    const content = (output as {content?: unknown} | null)?.content
    return Array.isArray(content)
        ? content.map((item) => (item as {text?: unknown})?.text ?? "").join("\n")
        : ""
}

/** The child turns a tool result reports, by session id. */
const reportedChildTurns = (output: unknown): [string, ChildUpdateStatus][] =>
    [...outputText(output).replace(CHILD_TEXT_FIELDS, "").matchAll(CHILD_TURN_RESULT)].flatMap(
        ([, sessionId, status]) =>
            CHILD_UPDATE_STATUSES.includes(status as ChildUpdateStatus)
                ? [[sessionId, status as ChildUpdateStatus] as [string, ChildUpdateStatus]]
                : [],
    )

/**
 * The `start_session` calls with a result, and the latest state of each child session: from its
 * child update rows and from the session tools' results, the later one winning.
 */
export const childSessionFacts = (messages: readonly UIMessage[]): ChildSessionFacts => {
    const calls: ChildSessionCall[] = []
    const updates: Record<string, ChildUpdateStatus> = {}
    for (const message of messages) {
        const update = message.role === "user" ? getMessageChildUpdate(message) : null
        if (update?.status) updates[update.sessionId] = update.status
        if (message.role !== "assistant") continue
        for (const part of message.parts) {
            if (!isToolPart(part.type)) continue
            const tool = part as ToolUIPart
            const failed = tool.state === "output-error"
            const pending = tool.state === "input-available"
            if ((tool.state !== "output-available" && !failed && !pending) || !tool.toolCallId)
                continue
            const name = canonicalClientToolName(partToolName(tool))
            if (CHILD_TURN_TOOLS.has(name))
                for (const [sessionId, status] of reportedChildTurns(tool.output))
                    updates[sessionId] = status
            if (name !== "start_session") continue
            const agent = (tool.input as {agent?: unknown} | undefined)?.agent
            calls.push({
                toolCallId: tool.toolCallId,
                agentRef: typeof agent === "string" && agent.trim() ? agent.trim() : null,
                ...(failed ? {failed: true as const} : {}),
                ...(pending ? {pending: true as const} : {}),
            })
        }
    }
    return {calls, updates}
}

export const sameChildSessionFacts = (a: ChildSessionFacts, b: ChildSessionFacts): boolean =>
    JSON.stringify(a) === JSON.stringify(b)

/**
 * The card state: running while the session runs, else the last child update the chat holds.
 * A session that stopped before its update reached the chat still reads as running, unless its
 * `start_session` call answered an error (`failed`): then no turn ran, and it reads as failed.
 */
export const childSessionStatus = (
    session: SessionStream,
    update: ChildUpdateStatus | undefined,
    failed = false,
): ChildSessionStatus =>
    session.flags?.is_running ? "running" : (update ?? (failed ? "failed" : "running"))

/**
 * Each call matched to the session whose `calling_session.tool_call_id` is the call's id. A
 * denied or refused call created no session and matches none; a session created before the
 * server stored the id matches none either.
 */
export const matchChildSessions = (
    facts: ChildSessionFacts,
    sessions: readonly SessionStream[],
): Map<string, MatchedChildSession> => {
    const byCallId = new Map<string, SessionStream>()
    for (const session of sessions) {
        const callId = session.calling_session?.tool_call_id
        if (callId) byCallId.set(callId, session)
    }
    const matched = new Map<string, MatchedChildSession>()
    for (const call of facts.calls) {
        const session = byCallId.get(call.toolCallId)
        if (!session) continue
        matched.set(call.toolCallId, {
            ...call,
            session,
            status: childSessionStatus(session, facts.updates[session.session_id], call.failed),
        })
    }
    return matched
}

/** The `start_session` calls of a turn that can have a session: sent, or answered without error. */
export const startSessionCalls = (
    parts: readonly unknown[],
): {callId: string; pending: boolean}[] =>
    parts.flatMap((part) => {
        const tool = part as ToolUIPart
        if (typeof tool?.type !== "string" || !isToolPart(tool.type) || !tool.toolCallId) return []
        // A failed call can have made a session that never ran: its row says so.
        if (!["input-available", "output-available", "output-error"].includes(tool.state)) return []
        return canonicalClientToolName(partToolName(tool)) === "start_session"
            ? [{callId: tool.toolCallId, pending: tool.state === "input-available"}]
            : []
    })

/** A child that runs but sent nothing for this long reads as stale. */
export const STALE_AFTER_MS = 10 * 60_000

/** What a row says of its session, from what the parent chat knows at `now`. */
export const childSessionState = ({
    child: {status, pending, session, hidden},
    interactions,
    now,
}: {
    child: {
        status: ChildSessionStatus
        pending?: true
        session: SessionStream
        /** The project's agent list does not hold its agent. */
        hidden: boolean
    }
    interactions: readonly SessionInteraction[] | null | undefined
    now: number
}): ChildSessionState => {
    if (hidden) return {kind: "private"}
    switch (status) {
        case "completed":
            return {kind: "done"}
        case "failed":
        case "lost":
        case "cancelled":
            return {kind: status}
        case "paused": {
            const waits = (interactions ?? []).filter(
                (row) => row.session_id === session.session_id,
            )
            // Until the list answers, an approval is the likely reason.
            return waits.length && !waits.some((row) => row.kind === "user_approval")
                ? {kind: "asked"}
                : {kind: "needs_approval"}
        }
        case "running": {
            if (pending && !session.flags?.is_running) return {kind: "starting"}
            const last = Date.parse(session.updated_at ?? "")
            const silent = Number.isNaN(last) ? 0 : now - last
            return silent >= STALE_AFTER_MS
                ? {kind: "stale", minutes: Math.floor(silent / 60_000)}
                : {kind: "running"}
        }
        default: {
            const unreachable: never = status
            return unreachable
        }
    }
}
