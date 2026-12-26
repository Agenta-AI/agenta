import type {SessionStream} from "@agenta/entities/session"
import {isAutomationSession, sessionActivityAt, sessionOpenTarget} from "@agenta/sessions/row"

/** What the sidebar needs of one session: to name it, mark it, group it and open it. */
export interface SidebarSession {
    sessionId: string
    /** The raw name; null until the session has one. */
    name: string | null
    /** Null for a session this browser created and the server has not resolved yet. */
    agentId: string | null
    /** The session whose agent started this one. */
    parentId: string | null
    ownerUserId: string | null
    activityAt: string | null
    pinned: boolean
    archived: boolean
    automation: boolean
    running: boolean
    /** A question or an approval waits for the person. */
    waiting: boolean
    /** The sandbox is up, with no turn in flight. */
    alive: boolean
}

/** Null for a session with no agent yet: there is nothing to open. */
export const toSidebarSession = (
    row: SessionStream,
    {pinned, waiting}: {pinned: ReadonlySet<string>; waiting: ReadonlySet<string>},
): SidebarSession | null => {
    const target = sessionOpenTarget(row)
    if (!target) return null
    return {
        sessionId: row.session_id,
        name: row.name?.trim() || null,
        agentId: target.appId,
        parentId: row.calling_session?.id ?? null,
        ownerUserId: row.owner_user_id ?? null,
        activityAt: sessionActivityAt(row),
        pinned: pinned.has(row.session_id),
        archived: Boolean(row.archived_at),
        automation: isAutomationSession(row),
        running: Boolean(row.flags?.is_running),
        waiting: waiting.has(row.session_id),
        alive: Boolean(row.flags?.is_alive),
    }
}

/** The one state a row marks; null marks nothing. Waiting ranks first: a person must act. */
export type SessionMark = "waiting" | "running" | "live" | "archived"

export const sessionMark = (
    session: Pick<SidebarSession, "waiting" | "running" | "alive" | "archived">,
): SessionMark | null => {
    if (session.waiting) return "waiting"
    if (session.running) return "running"
    if (session.archived) return "archived"
    return session.alive ? "live" : null
}
