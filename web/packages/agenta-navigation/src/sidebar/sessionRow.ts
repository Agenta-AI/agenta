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
    /** Below a pinned session, while started sessions show: it stands in Pinned, under its pin. */
    underPin: boolean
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
        underPin: false,
        archived: Boolean(row.archived_at),
        automation: isAutomationSession(row),
        running: Boolean(row.flags?.is_running),
        waiting: waiting.has(row.session_id),
        alive: Boolean(row.flags?.is_alive),
    }
}

/** What a row marks. */
export type SessionMark = "waiting" | "running" | "archived" | "automation" | "live"

/** The one mark of a row; null marks nothing. Waiting ranks first: a person must act. */
export const sessionMark = (
    session: Pick<SidebarSession, "waiting" | "running" | "alive" | "archived" | "automation">,
): SessionMark | null => {
    if (session.waiting) return "waiting"
    if (session.running) return "running"
    if (session.archived) return "archived"
    if (session.automation) return "automation"
    return session.alive ? "live" : null
}

/** What a closed heading says of the sessions under it: only what a person may have to act on. */
export const groupMark = (
    sessions: readonly Pick<SidebarSession, "waiting" | "running">[],
): SessionMark | null => {
    if (sessions.some((session) => session.waiting)) return "waiting"
    return sessions.some((session) => session.running) ? "running" : null
}
