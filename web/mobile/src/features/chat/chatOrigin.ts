import type {SessionStream} from "@agenta/entities/session"

import type {CallingSession} from "../agent-layout/useCallingSession"

/** What started a chat, for the line over its first message. */
export type ChatOrigin =
    | {kind: "session"; id: string; agentId: string | null; agent: string | null}
    /** The session that started it was deleted: its agent's name stays, with no link. */
    | {kind: "gone"; agentId: string | null; agent: string | null}
    /** Not the reader's to see: the line says so and names nothing. */
    | {kind: "hidden"}
    | {kind: "automation"; id: string}
    | {kind: "api"}

/** A chat someone opened by hand, or one still loading what started it, has no line. */
export const chatOriginOf = (
    session: SessionStream | null | undefined,
    calling: CallingSession,
): ChatOrigin | null => {
    if (!session) return null
    if (session.calling_session) {
        if (calling.kind === "session")
            return {
                kind: "session",
                id: calling.id,
                agentId: calling.agentId,
                agent: calling.agent,
            }
        if (calling.kind === "gone")
            return {kind: "gone", agentId: calling.agentId, agent: calling.agent}
        if (calling.kind === "hidden") return {kind: "hidden"}
        return null
    }
    if (session.origin === "trigger" && session.trigger)
        return {kind: "automation", id: session.trigger.id}
    if (session.origin === "api") return {kind: "api"}
    return null
}
