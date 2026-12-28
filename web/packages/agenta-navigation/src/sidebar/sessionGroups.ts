import {
    applyManualOrder,
    applyManualOrderByActivity,
    SIDEBAR_AGENT_GROUP_ZONE,
    SIDEBAR_STATUS_GROUP_ZONE,
    sidebarSessionZone,
} from "../reorder"

import type {SessionFilters} from "./sessionFilters"
import type {SidebarSession} from "./sessionRow"

/** What a heading stands for. The host writes its words. */
export type SessionHeading =
    | {kind: "pinned"}
    | {kind: "recent"}
    | {kind: "today"}
    | {kind: "yesterday"}
    | {kind: "day"; date: Date; thisYear: boolean}
    | {kind: "undated"}
    | {kind: "automations"}
    | {kind: "agent"; agentId: string}
    | {kind: "no-agent"}
    | {kind: "status"; status: "waiting" | "running" | "live" | "idle"}

export interface SessionGroup {
    key: string
    heading: SessionHeading
    sessions: SidebarSession[]
}

const DAY_MS = 86_400_000

/** Local midnight: 11pm last night is Yesterday. */
const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0)

const dayHeading = (activityAt: string | null, now: number): [string, SessionHeading] => {
    const time = Date.parse(activityAt ?? "")
    if (Number.isNaN(time)) return ["date:unknown", {kind: "undated"}]
    const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY_MS)
    if (days <= 0) return ["date:today", {kind: "today"}]
    if (days === 1) return ["date:yesterday", {kind: "yesterday"}]
    const date = new Date(startOfDay(time))
    return [
        `date:${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
        {kind: "day", date, thisYear: date.getFullYear() === new Date(now).getFullYear()},
    ]
}

const statusOf = (session: SidebarSession) =>
    session.waiting ? "waiting" : session.running ? "running" : session.alive ? "live" : "idle"

const inPinned = (session: SidebarSession) => session.pinned || session.underPin

/** Finds the session at the top of a session's tree. A tree never spans Pinned and another heading. */
const rootFinder = (sessions: readonly SidebarSession[]) => {
    const byId = new Map(sessions.map((session) => [session.sessionId, session]))
    return (session: SidebarSession): string => {
        const seen = new Set<string>()
        let at = session
        for (;;) {
            seen.add(at.sessionId)
            const parent = byId.get(at.parentId ?? "")
            if (!parent || inPinned(parent) !== inPinned(at) || seen.has(parent.sessionId))
                return at.sessionId
            at = parent
        }
    }
}

/**
 * When each session's tree was last active: the days group a tree by it, so a session and the
 * sessions it started never stand on two days. Read by `sessionId`.
 */
const treeActivity = (sessions: readonly SidebarSession[]) => {
    const rootOf = rootFinder(sessions)
    const newest = new Map<string, string>()
    const roots = new Map<string, string>()
    for (const session of sessions) {
        const root = rootOf(session)
        roots.set(session.sessionId, root)
        const known = newest.get(root)
        const at = session.activityAt
        if (at && (!known || Date.parse(at) > Date.parse(known))) newest.set(root, at)
    }
    return (id: string) => newest.get(roots.get(id) ?? id) ?? null
}

/** How a list is arranged. Its type counts: a list of automation runs only needs no heading for them. */
type SessionArrangement = Pick<SessionFilters, "groupBy" | "type">

/** The heading one session sits under, with its key. Pins and their trees lead under every grouping. */
const headingOf = (
    session: SidebarSession,
    {groupBy, type}: SessionArrangement,
    now: number,
    activityAt: (id: string) => string | null,
): [string, SessionHeading] => {
    if (inPinned(session)) return ["pinned", {kind: "pinned"}]
    switch (groupBy) {
        case "none":
            return ["recent", {kind: "recent"}]
        case "date":
            return dayHeading(activityAt(session.sessionId), now)
        case "status": {
            const status = statusOf(session)
            return [`status:${status}`, {kind: "status", status}]
        }
        case "agent":
            // Runs of a schedule sit together, so they never bury an agent's chats.
            if (session.automation && type !== "automation")
                return ["automations", {kind: "automations"}]
            return session.agentId
                ? [`agent:${session.agentId}`, {kind: "agent", agentId: session.agentId}]
                : ["agent:none", {kind: "no-agent"}]
        default: {
            const unknown: never = groupBy
            return unknown
        }
    }
}

const STATUS_ORDER = ["waiting", "running", "live", "idle"]

/** Where a heading sorts among the others; equal ranks keep the order `compare` gives. */
const rankOf = (heading: SessionHeading): number => {
    switch (heading.kind) {
        case "pinned":
            return -1
        case "status":
            return STATUS_ORDER.indexOf(heading.status)
        case "day":
            return 2
        case "yesterday":
        case "automations":
            return 1
        case "undated":
        case "no-agent":
            return 3
        case "today":
        case "recent":
        case "agent":
            return 0
        default: {
            const unknown: never = heading
            return unknown
        }
    }
}

export interface SessionGroupOrder {
    /** Orders two agents before the person arranges them. */
    compareAgents: (a: string, b: string) => number
    /** The ids the person arranged in one zone. */
    manual: (zone: string) => readonly string[]
}

/** The zone the headings are arranged in; a date or a flat list has a fixed order. */
export const headingZone = (heading: SessionHeading): string | undefined =>
    heading.kind === "agent"
        ? SIDEBAR_AGENT_GROUP_ZONE
        : heading.kind === "status"
          ? SIDEBAR_STATUS_GROUP_ZONE
          : undefined

/** The zone a heading's sessions are arranged in, if they can be. */
export const sessionZone = (group: Pick<SessionGroup, "key" | "heading">): string | undefined =>
    headingZone(group.heading) ? sidebarSessionZone(group.key) : undefined

/** The sessions under their headings, in the order the sidebar shows both. No group is empty. */
export const groupSessions = (
    sessions: readonly SidebarSession[],
    arrangement: SessionArrangement,
    now: number,
    order?: SessionGroupOrder,
): SessionGroup[] => {
    const groups = new Map<string, SessionGroup>()
    const activityAt = treeActivity(sessions)
    for (const session of sessions) {
        const [key, heading] = headingOf(session, arrangement, now, activityAt)
        const group = groups.get(key)
        if (group) group.sessions.push(session)
        else groups.set(key, {key, heading, sessions: [session]})
    }
    const compare = (a: SessionGroup, b: SessionGroup) => {
        if (a.heading.kind === "day" && b.heading.kind === "day")
            return b.heading.date.getTime() - a.heading.date.getTime()
        if (a.heading.kind === "agent" && b.heading.kind === "agent")
            return order?.compareAgents(a.heading.agentId, b.heading.agentId) ?? 0
        return rankOf(a.heading) - rankOf(b.heading)
    }
    const sorted = [...groups.values()].sort(compare)
    if (!order) return sorted
    const placed = sorted.map((group) => {
        const zone = sessionZone(group)
        const saved = zone ? order.manual(zone) : []
        if (!saved.length) return group
        const rows = applyManualOrderByActivity(
            group.sessions,
            (session) => session.sessionId,
            (session) => session.activityAt,
            saved,
        )
        return {...group, sessions: rows}
    })
    const zone = placed.map((group) => headingZone(group.heading)).find(Boolean)
    if (!zone) return placed
    const movable = applyManualOrder(
        placed.filter((group) => headingZone(group.heading)),
        (group) => group.key,
        order.manual(zone),
        "trail",
    )
    return placed.map((group) => (headingZone(group.heading) ? (movable.shift() ?? group) : group))
}

/** The first `limit` trees of a group, the open session's with them. A tree is never cut. */
export const limitSessions = (
    sessions: readonly SidebarSession[],
    limit: number,
    openId: string | null,
): SidebarSession[] => {
    const rootOf = rootFinder(sessions)
    const open = sessions.find((session) => session.sessionId === openId)
    const roots = new Set([...(open ? [open] : []), ...sessions].map(rootOf))
    const keep = new Set([...roots].slice(0, limit))
    return sessions.filter((session) => keep.has(rootOf(session)))
}
