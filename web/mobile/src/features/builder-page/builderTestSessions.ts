import {type ChildUpdateStatus, getMessageChildUpdate} from "@agenta/chat/assets"
import {isToolPart, partToolName} from "@agenta/chat/model"
import type {SessionStream} from "@agenta/entities/session"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import type {ToolUIPart, UIMessage} from "ai"

/** One `start_session` call of the builder chat that has a result. */
export interface TestSessionCall {
    toolCallId: string
    /** The agent the call names: a slug or an id, as the builder wrote it. */
    agentRef: string | null
}

/** What the chat's messages say about its test sessions. */
export interface TestSessionFacts {
    calls: TestSessionCall[]
    /** The last child update of each child session, by session id. */
    updates: Record<string, ChildUpdateStatus>
}

/** The state a test session card shows. */
export type TestSessionStatus = ChildUpdateStatus

/** A `start_session` call matched to the session it created. */
export interface TestSession {
    toolCallId: string
    agentRef: string | null
    session: SessionStream
    status: TestSessionStatus
}

/** The `start_session` calls with a result and the latest child update of each session. */
export const testSessionFacts = (messages: readonly UIMessage[]): TestSessionFacts => {
    const calls: TestSessionCall[] = []
    const updates: Record<string, ChildUpdateStatus> = {}
    for (const message of messages) {
        const update = message.role === "user" ? getMessageChildUpdate(message) : null
        if (update?.status) updates[update.sessionId] = update.status
        if (message.role !== "assistant") continue
        for (const part of message.parts) {
            if (!isToolPart(part.type)) continue
            const tool = part as ToolUIPart
            if (tool.state !== "output-available" || !tool.toolCallId) continue
            if (canonicalClientToolName(partToolName(tool)) !== "start_session") continue
            const agent = (tool.input as {agent?: unknown} | undefined)?.agent
            calls.push({
                toolCallId: tool.toolCallId,
                agentRef: typeof agent === "string" && agent.trim() ? agent.trim() : null,
            })
        }
    }
    return {calls, updates}
}

export const sameTestSessionFacts = (a: TestSessionFacts, b: TestSessionFacts): boolean =>
    JSON.stringify(a) === JSON.stringify(b)

/**
 * The card state: running while the session runs, else the last child update the chat holds.
 * A session that stopped before its update reached the chat still reads as running.
 */
export const testSessionStatus = (
    session: SessionStream,
    update: ChildUpdateStatus | undefined,
): TestSessionStatus => (session.flags?.is_running ? "running" : (update ?? "running"))

/**
 * Each call matched to the session whose `calling_session.tool_call_id` is the call's id. A
 * denied or refused call created no session and matches none; a session created before the
 * server stored the id matches none either.
 */
export const matchTestSessions = (
    facts: TestSessionFacts,
    sessions: readonly SessionStream[],
): Map<string, TestSession> => {
    const byCallId = new Map<string, SessionStream>()
    for (const session of sessions) {
        const callId = session.calling_session?.tool_call_id
        if (callId) byCallId.set(callId, session)
    }
    const matched = new Map<string, TestSession>()
    for (const call of facts.calls) {
        const session = byCallId.get(call.toolCallId)
        if (!session) continue
        matched.set(call.toolCallId, {
            ...call,
            session,
            status: testSessionStatus(session, facts.updates[session.session_id]),
        })
    }
    return matched
}
