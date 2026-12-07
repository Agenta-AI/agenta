import {sessionListQueryOptions, type SessionListFilters} from "@agenta/entities/session"
import {
    MAX_SESSION_IDS_PER_QUERY,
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
        limit,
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
