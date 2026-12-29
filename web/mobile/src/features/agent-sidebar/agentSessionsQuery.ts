import {
    MAX_SESSION_IDS_PER_QUERY,
    sessionListQueryOptions,
    type SessionListFilters,
    type SessionStream,
} from "@agenta/entities/session"
import {
    MAX_SESSION_QUERY_LIMIT,
    sidebarSessionRequestFilters,
    type SidebarSessionFilters,
} from "@agenta/navigation"

/** What the agent sidebar's filter menu narrows the list by: server predicates only. */
type AgentSessionsNarrowing = Pick<
    SessionListFilters,
    "flags" | "origins" | "excludeOrigins" | "activityFloor" | "sessionIds" | "excludeSessionIds"
>

/**
 * The agent sidebar's filters (Type, Status, Last activity) as the session list's server
 * predicates, from the main sidebar's own mapping (`sidebarSessionRequestFilters`). "Waiting" is
 * the sessions with a pending interaction (`waitingIds`), and "Idle" leaves them out: the server's
 * idle ("no sandbox up") also matches a session that still waits for the person, and waiting
 * ranks first. Both need `waitingIds`; null while that list loads.
 */
export const agentSessionsNarrowing = (
    filters: SidebarSessionFilters,
    waitingIds: string[] | null,
): AgentSessionsNarrowing | null => {
    const usesWaiting = filters.status === "waiting" || filters.status === "idle"
    if (usesWaiting && waitingIds === null) return null
    const request = sidebarSessionRequestFilters(filters)
    // Capped as the main sidebar caps it: a longer list is a 422 from the server.
    const capped = [...(waitingIds ?? [])].sort().slice(0, MAX_SESSION_IDS_PER_QUERY)
    return {
        flags: request.flags,
        sessionIds: filters.status === "waiting" ? capped : undefined,
        // On the server, before the page limit, so a page of waiting sessions cannot empty the
        // Idle list.
        excludeSessionIds: filters.status === "idle" && capped.length ? capped : undefined,
        origins: request.origin ? [request.origin] : undefined,
        excludeOrigins: request.excludeOrigins.length ? request.excludeOrigins : undefined,
        activityFloor: request.oldest,
    }
}

/**
 * Whether a row the list already holds passes the list's own predicates, checked in the browser
 * the way the server checks them. For a row the list keeps on screen while it reloads (one
 * unpinned a moment ago): a row the current filters would not return must not show meanwhile.
 */
export const matchesAgentSessionsNarrowing = (
    row: SessionStream,
    narrowing: AgentSessionsNarrowing,
): boolean => {
    const {flags, origins, excludeOrigins, activityFloor, sessionIds, excludeSessionIds} = narrowing
    if (sessionIds && !sessionIds.includes(row.session_id)) return false
    if (excludeSessionIds?.includes(row.session_id)) return false
    if (flags) {
        if (flags.is_running !== undefined && Boolean(row.flags?.is_running) !== flags.is_running)
            return false
        if (flags.is_alive !== undefined && Boolean(row.flags?.is_alive) !== flags.is_alive)
            return false
        if (
            flags.is_attached !== undefined &&
            Boolean(row.flags?.is_attached) !== flags.is_attached
        )
            return false
    }
    // As on the server: a row with no origin stamp passes an exclusion but not an inclusion.
    if (origins && (!row.origin || !origins.includes(row.origin))) return false
    if (excludeOrigins && row.origin && excludeOrigins.includes(row.origin)) return false
    if (activityFloor) {
        // The DAO compares `coalesce(updated_at, created_at) >= oldest`.
        const activity = row.updated_at ?? row.created_at
        if (!activity || Date.parse(activity) < Date.parse(activityFloor)) return false
    }
    return true
}

/**
 * The server's total less the sessions that show under a pin instead: the loaded ones that moved
 * there, and the ones not loaded yet that the list's own filters would return. "Show N older
 * sessions" then counts only sessions the list does not show.
 */
export const totalOutsidePins = (
    serverTotal: number | null,
    loaded: readonly SessionStream[],
    subtree: readonly SessionStream[],
    narrowing: AgentSessionsNarrowing | null,
    newerSubtree = false,
): number | "more" | null => {
    if (serverTotal === null) return null
    const loadedIds = new Set(loaded.map((row) => row.session_id))
    const counted = subtree.filter(
        (row) =>
            loadedIds.has(row.session_id) ||
            (narrowing !== null && matchesAgentSessionsNarrowing(row, narrowing)),
    )
    // A later tree may include new children absent from the older total. Keep the link
    // without claiming an exact count until the list catches up.
    if (
        newerSubtree &&
        serverTotal > loaded.length &&
        counted.some((row) => !loadedIds.has(row.session_id))
    )
        return "more"
    return serverTotal - counted.length
}

/** How the agent sidebar reads its pinned sessions: by id, archived ones included. */
type AgentPinnedSessions = Pick<SessionListFilters, "sessionIds" | "includeArchived" | "expand">

/**
 * The split for pinned sessions: `pinned` reads this agent's pins by id (null without pins), and
 * `rest` leaves them out of the list, so a pin shows once, in its own group.
 *
 * A pin overrides the filter menu. Type, Status, Last activity and the sub-sessions switch narrow
 * `rest` only, so the pins never wait on the waiting list either: `rest` is null while that list
 * loads (`narrowing` null), and `pinned` is not. The `trigger` expansion names a pinned automation
 * session.
 */
export const agentSessionsPinSplit = (
    narrowing: AgentSessionsNarrowing | null,
    pinnedIds: readonly string[],
): {pinned: AgentPinnedSessions | null; rest: AgentSessionsNarrowing | null} => {
    if (pinnedIds.length === 0) return {pinned: null, rest: narrowing}
    const pins = [...pinnedIds].sort().slice(0, MAX_SESSION_IDS_PER_QUERY)
    const pinned: AgentPinnedSessions = {
        sessionIds: pins,
        includeArchived: true,
        expand: ["trigger"],
    }
    if (!narrowing) return {pinned, rest: null}
    const excluded = [...new Set([...(narrowing.excludeSessionIds ?? []), ...pins])]
    return {
        pinned,
        rest: {...narrowing, excludeSessionIds: excluded.slice(0, MAX_SESSION_IDS_PER_QUERY)},
    }
}

/** The first page of one agent's session list, with the total. Under the list's own key prefix,
 * so renames, archives and new turns refresh it too. The agent sidebar lists it (narrowed by its
 * filters); the switcher reads it at limit 1 for the latest session. */
export const agentSessionsQuery = (
    projectId: string,
    agentId: string,
    limit: number,
    narrowing: AgentSessionsNarrowing | AgentPinnedSessions = {},
) => {
    const options = sessionListQueryOptions({
        projectId,
        agentId,
        includeTotal: true,
        // The pinned read asks for one row per pin, up to 500 ids. The server answers 422 above
        // a page of 200, which failed the whole Pinned group instead of showing 200 of them.
        limit: Math.min(limit, MAX_SESSION_QUERY_LIMIT),
        ...narrowing,
    })
    return {
        queryKey: [...options.queryKey, "first-page"],
        queryFn: async ({signal}: {signal?: AbortSignal}) => {
            const page = await options.queryFn({pageParam: null, signal})
            // An error, not an empty list: a failed refresh keeps the rows it had.
            if (!page) throw new Error("The session list did not load")
            return page
        },
        staleTime: 30_000,
    }
}
