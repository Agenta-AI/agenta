import {
    livenessPollInterval,
    MAX_SESSION_IDS_PER_QUERY,
    querySessions,
    SESSION_IDLE_POLL_MS,
    querySessionsFlatPage,
    type SessionStream,
} from "@agenta/entities/session"
import {
    agentWorkflowsListQueryStateAtom,
    appWorkflowsListQueryAtom,
    builderAgentWorkflowIdAtom,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {isAutomationSession, sessionActivityAt, sessionOpenTarget} from "@agenta/sessions/row"
import {actionableInteractionsQueryOptions, pinnedSessionIdsAtom} from "@agenta/sessions/state"
import {
    pinnedSubtreeQueryOptions,
    pinnedSubtreeState,
    readAt,
    splitPinnedSubtree,
} from "@agenta/sessions/tree"
import {idleReadyAtom, projectIdAtom} from "@agenta/shared/state"
import {atom, type Getter} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery, queryClientAtom} from "jotai-tanstack-query"

import {MAIN_SIDEBAR_SCOPE_ID, SESSIONS_SIDEBAR_KEY} from "../constants"
import {
    applyManualOrder,
    applyManualOrderByActivity,
    SIDEBAR_AGENT_GROUP_ZONE,
    SIDEBAR_STATUS_GROUP_ZONE,
    sidebarManualOrderAtomFamily,
    sidebarManualOrdersAtom,
    sidebarReorderActiveAtom,
    sidebarSessionZone,
} from "../reorder"
import {
    sidebarAlwaysOpenGroupsAtomFamily,
    sidebarOpenFilterMenusAtomFamily,
    sidebarOpenGroupsAtomFamily,
    sidebarPopupGroupsAtomFamily,
} from "../state"

import {
    PINNED_GROUP_KEY,
    sidebarSessionToggledGroupsAtomFamily,
    ACTIVITY_WINDOW_HOURS,
    sidebarSessionFiltersAtomFamily,
    type SidebarSessionGroupBy,
    sidebarSessionFiltersDirtyAtomFamily,
    sidebarSessionAgentHeadingLimit,
    type SidebarSessionFilters,
} from "./sessionFilters"
import {
    sidebarSessionTreeCollapsedAtomFamily,
    sidebarSessionTreeFocusAtomFamily,
    sidebarSessionTreeReportedAtomFamily,
    withSidebarSessionTree,
    type SidebarSessionTreeRow,
} from "./sessionTree"
import type {SidebarEntityGroup, SidebarEntityRef, SidebarEntityReorder} from "./types"

/** A session row as the sidebar needs it: enough to label it, dot it, and open it. */
export interface SessionSidebarRef extends SidebarEntityRef {
    sessionId: string
    /** Null until the session resolves an open target (a client-created row has none yet). */
    appId: string | null
    pinned: boolean
    /** Below a pinned session while child sessions show: it sits in Pinned, under its pin. */
    underPin?: boolean
    alive: boolean
    /** The owning agent's workflow id — the grouping key, and what the agent facet filters on. */
    agentId: string | null
    agentName?: string | null
    /** A turn is in flight — the row spins. Resolved for rendered rows only. */
    running: boolean
    /** A trigger-originated run, not a human chat — the row carries the automation glyph. */
    isAutomation: boolean
    /** A human gate is open on this session. Resolved for grouped scopes only. */
    waiting?: boolean
    /** Deliberately hidden. The row fades and its menu drops the verbs that make no sense. */
    archived: boolean
    /** Sharing (M3): the owner (null = ownerless). */
    ownerUserId?: string | null
    /** Last activity, for the date buckets. */
    activityAt?: string | null
    /** Which heading this row sits under, resolved against the active `groupBy`. */
    groupKey?: string
    /** That heading's text. Carried here so the headings atom needs no second derivation. */
    groupLabel?: string
    /** Where that heading sorts, ascending. Resolved with the bucket — see `sidebarSessionGroup`. */
    groupRank?: number
    /** The session that started this one, when an agent did. */
    parentId?: string | null
    /** The row's place in its heading's session tree. Set only while the tree shows. */
    tree?: SidebarSessionTreeRow
}

/** Deliberately small — the sidebar shows the top of the list, and the sessions page owns
 * search, filters and paging. Gated by the group's open state like every other entity, so a
 * collapsed Sessions group costs nothing. Pins are fetched by id in their own query: a pinned
 * session older than this window must still appear. */
const SIDEBAR_SESSION_LIMIT = 20

/** Scopes that group and filter fetch a wider window: a heading over one row says nothing, and
 * a filter needs more than the top of the list to narrow. Others keep the original window. */
const SCOPE_SESSION_LIMIT: Record<string, number> = {
    "mobile-main": 50,
    [MAIN_SIDEBAR_SCOPE_ID]: 50,
}

const scopeLimit = (scopeId: string) => SCOPE_SESSION_LIMIT[scopeId] ?? SIDEBAR_SESSION_LIMIT

/** Scopes whose rail groups and filters. Everything below is gated on this so a scope that does
 * neither issues exactly the request, and takes exactly the subscriptions, it always did. */
const GROUPED_SCOPES = new Set(["mobile-main", MAIN_SIDEBAR_SCOPE_ID])
const scopeGroups = (scopeId: string) => GROUPED_SCOPES.has(scopeId)

/**
 * A sidebar's filters as the session list's server predicates. The main sidebar and the agent
 * sidebar both send these. Every filter is a server predicate: narrowing a fetched page would
 * filter the window, not the set. Liveness maps onto the row's mirrored flags; the agent onto
 * the turns' references. "Waiting" is not here: it is an id set from the pending interactions.
 */
export const sidebarSessionRequestFilters = (filters: SidebarSessionFilters) => {
    const flags: {is_running?: boolean; is_alive?: boolean} = {}
    if (filters.status === "running") flags.is_running = true
    if (filters.status === "idle") flags.is_alive = false
    // A date floor, not a cursor: the DAO reads `windowing.oldest` as
    // `coalesce(updated_at, created_at) >= oldest`, so this is a real server predicate.
    const hours = ACTIVITY_WINDOW_HOURS[filters.activity]
    return {
        // NOT one `references` list: the DAO matches it with JSONB containment, so two ids ask
        // for sessions belonging to BOTH agents. Selecting several means one request each.
        agentIds: filters.agentIds,
        flags: Object.keys(flags).length ? flags : undefined,
        // The rail never lists archived sessions; the sessions page owns the archive.
        includeArchived: false,
        // Chat and automation SWAP the list; `all` mixes them. Every direction is the server's
        // own `origin` predicate, so none of them narrows a page after fetching it.
        origin: filters.type === "automation" ? ("trigger" as const) : undefined,
        // Child sessions sit under their parent only when the filter shows them.
        excludeOrigins: [
            ...(filters.type === "chat" ? (["trigger"] as const) : []),
            ...(filters.childSessions ? [] : (["calling_session"] as const)),
        ],
        oldest: hours ? new Date(Date.now() - hours * 3_600_000).toISOString() : undefined,
    }
}

/** Poll fast for running work and keep a slow baseline for cross-client discovery. */
export const livePollInterval = (rows: SessionStream[] | null | undefined) =>
    livenessPollInterval(rows, {idle: SESSION_IDLE_POLL_MS})

/**
 * One request per selected agent, merged — see `sidebarSessionRequestFilters` on why they cannot be one.
 *
 * Unioned by session id and re-sorted by last activity, which is the order the server would have
 * returned had it been able to answer in one query. Each request carries the full window, so the
 * merge widens coverage rather than splitting it.
 */
const queryByAgents = async (
    agentIds: readonly string[],
    run: (references: {id: string}[] | undefined) => Promise<SessionStream[] | null>,
): Promise<SessionStream[] | null> => {
    if (agentIds.length === 0) return run(undefined)
    const pages = await Promise.all(agentIds.map((id) => run([{id}])))
    const byId = new Map<string, SessionStream>()
    for (const page of pages) for (const row of page ?? []) byId.set(row.session_id, row)
    const activity = (row: SessionStream) =>
        new Date(row.updated_at ?? row.created_at ?? 0).getTime()
    return [...byId.values()].sort((a, b) => activity(b) - activity(a))
}

/** `queryByAgents` over tail reads: any agent with more below it means the rail has more. */
const walkByAgents = async (
    agentIds: readonly string[],
    run: (references: {id: string}[] | undefined) => Promise<SessionPageWalk>,
): Promise<SessionPageWalk> => {
    let more = false
    const rows = await queryByAgents(agentIds, async (references) => {
        const walk = await run(references)
        more = more || walk.more
        return walk.rows
    })
    return {rows: rows ?? [], more}
}

/**
 * The largest `windowing.limit` the sessions query accepts. Above it the server answers 422, so a
 * request that widens past this returns nothing at all rather than a truncated page.
 */
export const MAX_SESSION_QUERY_LIMIT = 200

/**
 * A tail read: the rows, and whether the server has more below the last one.
 *
 * `more` cannot be inferred from `rows.length`. Row validation drops a row the frontend schema
 * does not know yet, so a full page can arrive short, and a length test would close paging one
 * page early on the same unknown enum value that used to end the walk.
 */
interface SessionPageWalk {
    rows: SessionStream[]
    more: boolean
}

interface SessionPageWalkParams {
    projectId: string
    references: {id: string}[] | undefined
    flags: {is_alive?: boolean; is_running?: boolean; is_attached?: boolean} | undefined
    includeArchived: boolean | undefined
    origin: Parameters<typeof querySessionsFlatPage>[0]["origin"]
    excludeOrigins: Parameters<typeof querySessionsFlatPage>[0]["excludeOrigins"]
    oldest: string | undefined
    newest: string | undefined
    sessionIds: string[] | undefined
    pages: number
    pageSize: number
    abortSignal: AbortSignal | undefined
}

/**
 * Read `pages` windows below `newest`, one fixed-size request at a time.
 *
 * The tail used to ask for `pageSize * pages` rows in a single request. Past the cap that is a
 * 422, so the fifth page at size 50 came back empty, the rail collapsed to its head window, and
 * no project with more than 250 sessions could reach an older one. Walking the server's own
 * cursor (`windowing.next` with the boundary it belongs to) keeps every request inside the cap.
 *
 * Still one read of the WHOLE tail per load, not an appended page, because that is what lets a
 * row archived elsewhere disappear from it. A short page means the list ended, so stop there
 * rather than spending the remaining round trips on nothing.
 */
const walkSessionPages = async ({
    pages,
    pageSize,
    newest,
    ...rest
}: SessionPageWalkParams): Promise<SessionPageWalk> => {
    const limit = Math.min(pageSize, MAX_SESSION_QUERY_LIMIT)
    const rows: SessionStream[] = []
    let cursor: {newest?: string; next?: string} = {newest}
    let more = false

    for (let page = 0; page < pages; page++) {
        const result = await querySessionsFlatPage({
            ...rest,
            newest: cursor.newest,
            next: cursor.next,
            limit,
            order: "descending",
            lowPriority: true,
        })
        // Throwing rather than returning what was read so far: a partial tail returned as a
        // success is stored as the whole list and never retried, which silently loses every row
        // below the page that failed.
        if (!result) throw new Error(`Session page ${page + 1} of ${pages} failed`)
        rows.push(...result.sessions)

        const nextCursor = result.windowing
        // `count` is what the server returned; `sessions` is what survived row validation, which
        // drops a row the frontend schema does not know yet. Reading the survivors here would
        // read one dropped row in a full page as the end of the list.
        more = result.count >= limit && Boolean(nextCursor?.next)
        if (!more) break
        cursor = {newest: nextCursor!.newest ?? undefined, next: nextCursor!.next!}
    }

    return {rows, more}
}

/**
 * Carry the previous rows through a key change, but only inside the same project.
 *
 * A facet click and a project switch both change the key. The first wants the old rows held so the
 * group does not blink empty mid-interaction; the second must not, because those rows belong to a
 * project you just left.
 */
const keepPreviousDataWithinProject = <T>(scopeId: string, projectId: string | null) =>
    scopeGroups(scopeId)
        ? (previous: T | undefined, previousQuery?: {queryKey: readonly unknown[]}) =>
              previousQuery?.queryKey[1] === projectId ? previous : undefined
        : undefined

/**
 * Sessions with a human interaction waiting on you.
 *
 * Two jobs: the id set the "Awaiting input" status pushes down to the server (there is no
 * predicate for it), and the amber dot a grouped rail paints on a blocked row. A grouped scope
 * therefore subscribes always; every other scope only while that status is picked, so a rail that
 * cannot show the dot still costs exactly one request.
 */
const sidebarWaitingIdsQueryAtomFamily = atomFamily((scopeId: string) =>
    atomWithQuery<string[] | null>((get) => {
        const projectId = get(projectIdAtom)
        const status = get(sidebarSessionFiltersAtomFamily(scopeId)).status
        // "Idle" needs the set too — to SUBTRACT it. A gated session is waiting, not idle.
        const needed = status === "waiting" || status === "idle"
        // Read here: the jotai getter is not valid inside a `queryFn` TanStack runs later.
        const queryClient = get(queryClientAtom)
        return {
            queryKey: ["sidebar-sessions-waiting", projectId],
            queryFn: async () => {
                // The shared gates flight, without this query's signal: aborting it would abort theirs.
                const rows = await queryClient.fetchQuery(
                    actionableInteractionsQueryOptions(projectId ?? ""),
                )
                // The interactions query applies no ORDER BY, so row order is not stable between
                // executions. Both session queries put this array in their cache key, and a pure
                // reorder would re-key them on every poll and re-fetch the whole tail. The server
                // sorts the id list anyway, so ordering it here costs nothing.
                //
                // Truncated because the id push-down is the filter: a longer list is a 422 and the
                // rail would show nothing at all rather than a subset. Sorting first makes which
                // ids survive stable across polls. Paging closes on its own once the capped set
                // runs out, since a short page ends the walk. Past 500 sessions gated at once the
                // rail lists 500 of them; there is no server predicate to narrow it further.
                return [...new Set((rows ?? []).map((row) => row.session_id))]
                    .sort()
                    .slice(0, MAX_SESSION_IDS_PER_QUERY)
            },
            enabled: Boolean(projectId) && (needed || scopeGroups(scopeId)),
            staleTime: 10_000,
            // A gate opens while you are looking elsewhere in the app, so focus alone is not
            // enough for the dot; faster while one is already open, since that is when more land.
            refetchInterval: (query) => ((query.state.data?.length ?? 0) > 0 ? 15_000 : 30_000),
            refetchOnWindowFocus: true,
        }
    }),
)

const sidebarSessionsQueryAtomFamily = atomFamily((scopeId: string) =>
    atomWithQuery<SessionStream[] | null>((get) => {
        const projectId = get(projectIdAtom)
        const filters = get(sidebarSessionFiltersAtomFamily(scopeId))
        const {agentIds, flags, includeArchived, origin, excludeOrigins, oldest} =
            sidebarSessionRequestFilters(filters)
        const waiting = filters.status === "waiting"
        const waitingQuery = get(sidebarWaitingIdsQueryAtomFamily(scopeId))
        const waitingIds = waitingQuery.data ?? null
        return {
            queryKey: [
                "sidebar-sessions",
                projectId,
                filters.agentIds,
                filters.status,
                filters.activity,
                filters.type,
                filters.childSessions,
                waiting ? waitingIds : null,
            ],
            // No abort signal: a session switch remounts the rail, and a read aborted with its
            // last observer started again for the next one. Without the signal the remounted rail
            // joins the head read in flight.
            queryFn: () =>
                queryByAgents(agentIds, (references) =>
                    querySessions({
                        projectId: projectId ?? "",
                        references,
                        flags,
                        includeArchived,
                        origin,
                        excludeOrigins,
                        oldest,
                        // No server predicate for "awaiting input" — ids are pushed down instead.
                        sessionIds: waiting ? (waitingIds ?? []) : undefined,
                        limit: scopeLimit(scopeId),
                        lowPriority: true,
                    }),
                ),
            // "Awaiting input" waits for the id set, or it would ask for everything.
            enabled: Boolean(projectId) && (!waiting || waitingIds !== null),
            // Without this every facet click is a cache miss that empties the group
            // mid-interaction. Held ONLY within a project: the key carries the project id too, so
            // an unconditional carry-over shows the previous project's sessions in a new one.
            placeholderData: keepPreviousDataWithinProject<SessionStream[] | null>(
                scopeId,
                projectId,
            ),
            staleTime: 30_000,
            refetchInterval: (query) => livePollInterval(query.state.data),
            refetchOnWindowFocus: true,
        }
    }),
)

/** Each page is one more round trip on every tail read — stop before it hurts. */
const MAX_SESSION_PAGES = 12

/**
 * What a page count and its frozen boundary belong to — change it and both are meaningless.
 *
 * The project is part of it. A count kept across a project switch renders the new project's whole
 * list at once, and a boundary kept across one freezes the tail at a timestamp from a list you are
 * no longer looking at. Both readers and the writer take it as a parameter rather than reading a
 * project atom of their own, so a site left behind fails to compile instead of drifting.
 */
const filtersKey = (filters: SidebarSessionFilters, projectId: string | null) =>
    [
        projectId ?? "",
        filters.agentIds.join(","),
        filters.status,
        filters.activity,
        filters.type,
    ].join("|")

const sessionPageCountStateAtomFamily = atomFamily((_scopeId: string) =>
    atom<{key: string; pages: number; boundary?: string}>({key: "", pages: 0}),
)

/**
 * How many pages BEYOND the polling head the rail has asked for.
 *
 * Self-resetting: a stored count from another predicate reads as 0, so switching a facet drops
 * you back to one page rather than firing a several-hundred-row request for a list you have not
 * scrolled yet.
 */
export const sidebarSessionPageCountAtomFamily = atomFamily((scopeId: string) =>
    atom(
        (get) => {
            const state = get(sessionPageCountStateAtomFamily(scopeId))
            const key = filtersKey(
                get(sidebarSessionFiltersAtomFamily(scopeId)),
                get(projectIdAtom),
            )
            return state.key === key ? state.pages : 0
        },
        (get, set, next: {pages: number; boundary?: string}) => {
            const key = filtersKey(
                get(sidebarSessionFiltersAtomFamily(scopeId)),
                get(projectIdAtom),
            )
            set(sessionPageCountStateAtomFamily(scopeId), {key, ...next})
        },
    ),
)

/**
 * Where the tail starts, frozen when the first page is asked for.
 *
 * NOT re-read from the head: the head polls, so any new session shifts its oldest row, and a
 * boundary taken live would re-key the tail query and refetch every loaded page on that tick.
 * Frozen, the tail is fetched once per page and the head's churn stays the head's problem.
 */
const sidebarSessionBoundaryAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const state = get(sessionPageCountStateAtomFamily(scopeId))
        const key = filtersKey(get(sidebarSessionFiltersAtomFamily(scopeId)), get(projectIdAtom))
        return state.key === key ? state.boundary : undefined
    }),
)

/** Oldest activity in the head window — where the next page starts. */
const oldestActivity = (rows: readonly SessionStream[]): string | undefined => {
    let oldest: string | undefined
    for (const row of rows) {
        const at = row.updated_at ?? row.created_at
        if (!at) continue
        if (!oldest || at < oldest) oldest = at
    }
    return oldest
}

/**
 * Sessions older than the polling head, one page per request.
 *
 * Deliberately NOT polled: a refetch interval on an accumulating list costs one request per page
 * per tick. Liveness stays on the head, which every changed row re-enters — activity ordering
 * means a session that just did something IS newest — so a stale copy down here always loses the
 * dedupe to the fresh one above.
 */
const sidebarSessionsOlderQueryAtomFamily = atomFamily((scopeId: string) =>
    atomWithQuery<SessionPageWalk>((get) => {
        const projectId = get(projectIdAtom)
        const filters = get(sidebarSessionFiltersAtomFamily(scopeId))
        const pages = get(sidebarSessionPageCountAtomFamily(scopeId))
        const {agentIds, flags, includeArchived, origin, excludeOrigins, oldest} =
            sidebarSessionRequestFilters(filters)
        const boundary = get(sidebarSessionBoundaryAtomFamily(scopeId))
        const waiting = filters.status === "waiting"
        const waitingQuery = get(sidebarWaitingIdsQueryAtomFamily(scopeId))
        const waitingIds = waitingQuery.data ?? null
        return {
            // `projectId` stays at index 1: `keepPreviousDataWithinProject` reads that slot to
            // tell a facet change from a project switch.
            queryKey: [
                "sidebar-sessions",
                projectId,
                "older",
                filters.agentIds,
                filters.status,
                filters.activity,
                filters.type,
                filters.childSessions,
                boundary ?? null,
                pages,
                waiting ? waitingIds : null,
            ],
            queryFn: ({signal}) =>
                walkByAgents(agentIds, (references) =>
                    walkSessionPages({
                        projectId: projectId ?? "",
                        references,
                        flags,
                        includeArchived,
                        origin,
                        excludeOrigins,
                        // The activity floor still applies; the boundary only narrows it further.
                        oldest,
                        newest: boundary,
                        // The same id push-down the head does. Without it the tail asks for every
                        // session older than the boundary, and the filter leaks on the second page.
                        sessionIds: waiting ? (waitingIds ?? []) : undefined,
                        pages,
                        pageSize: scopeLimit(scopeId),
                        abortSignal: signal,
                    }),
                ),
            // Nothing to page until the head has landed, and no pages asked for yet.
            enabled:
                Boolean(projectId) &&
                pages > 0 &&
                Boolean(boundary) &&
                (!waiting || waitingIds !== null),
            placeholderData: keepPreviousDataWithinProject<SessionPageWalk>(scopeId, projectId),
            staleTime: 30_000,
            refetchOnWindowFocus: false,
        }
    }),
)

/**
 * What the rail needs to page: whether more exist, whether a page is in flight, and how to ask.
 *
 * `loadMore` asks for one more page rather than appending a cursor page to the rows already held,
 * so every reload re-reads the whole tail. That is what lets a row archived elsewhere disappear
 * from it. `walkSessionPages` does the re-read as one fixed-size request per page.
 */
export const sidebarSessionPagingAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const pages = get(sidebarSessionPageCountAtomFamily(scopeId))
        const head = get(sidebarSessionsQueryAtomFamily(scopeId))
        const older = get(sidebarSessionsOlderQueryAtomFamily(scopeId))
        const pageSize = scopeLimit(scopeId)
        const headFull = (head.data?.length ?? 0) >= pageSize
        return {
            hasMore:
                pages < MAX_SESSION_PAGES && (pages === 0 ? headFull : Boolean(older.data?.more)),
            isLoadingMore: older.isFetching,
            isError: older.isError,
        }
    }),
)

/** Ask for one more page. No-op mid-drag: the engine caches every row's rect at dragstart. */
export const loadMoreSidebarSessionsAtomFamily = atomFamily((scopeId: string) =>
    atom(null, (get, set) => {
        if (get(sidebarReorderActiveAtom)) return
        const paging = get(sidebarSessionPagingAtomFamily(scopeId))
        if (!paging.hasMore || paging.isLoadingMore) return
        const pages = get(sidebarSessionPageCountAtomFamily(scopeId))
        // The first page fixes the boundary off the head as it stands right now; later pages keep
        // it, so the tail is not re-fetched every time the head polls.
        const boundary =
            get(sidebarSessionBoundaryAtomFamily(scopeId)) ??
            oldestActivity(get(sidebarSessionsQueryAtomFamily(scopeId)).data ?? [])
        if (!boundary) return
        set(sidebarSessionPageCountAtomFamily(scopeId), {pages: pages + 1, boundary})
    }),
)

/**
 * The pin ids the pinned read asks for. Capped as the agent sidebar caps them
 * (`agentSessionsPinSplit`): a longer list is a 422 and the Pinned group would show nothing at
 * all. Sorted first, so which ids survive is stable. The merge below reads the same set, since
 * the read only speaks for the ids it asked about.
 */
const queriedPinnedIds = (pinnedIds: readonly string[]): string[] =>
    [...pinnedIds].sort().slice(0, MAX_SESSION_IDS_PER_QUERY)

const sidebarPinnedSessionsQueryAtomFamily = atomFamily((scopeId: string) =>
    atomWithQuery<SessionStream[] | null>((get) => {
        const projectId = get(projectIdAtom)
        // No `limit`: an unwindowed by-id read returns every listed id, where a page would cut
        // them at 200.
        const pinnedIds = queriedPinnedIds(get(pinnedSessionIdsAtom))
        return {
            // No filter in the key: a pin is read by id alone, so a filter change re-reads nothing.
            queryKey: ["sidebar-sessions-pinned", projectId, pinnedIds],
            // A pin overrides the rail's filters. Agent, status, type, last activity and the
            // sub-sessions switch narrow the rows below the pins, never the pins: a pinned session
            // is one you asked to keep in reach. Archived pins stay pinned too.
            //
            // No abort signal, as for the head rows above: a remount joins the read in flight.
            queryFn: () =>
                querySessions({
                    projectId: projectId ?? "",
                    sessionIds: pinnedIds,
                    includeArchived: true,
                    lowPriority: true,
                }),
            enabled: Boolean(projectId) && pinnedIds.length > 0,
            placeholderData: keepPreviousDataWithinProject<SessionStream[] | null>(
                scopeId,
                projectId,
            ),
            staleTime: 30_000,
            refetchInterval: (query) => livePollInterval(query.state.data),
            refetchOnWindowFocus: true,
        }
    }),
)

/** Null when the row has no open target yet (no turns) — the sidebar drops it rather than
 * rendering a link to `/apps/null`. */
const toSidebarRef = (row: SessionStream, pinned: Set<string>): SessionSidebarRef | null => {
    const target = sessionOpenTarget(row)
    if (!target) return null
    return {
        id: row.session_id,
        sessionId: row.session_id,
        // Raw, so the row menu's rename prefills the real name instead of the label's fallback.
        name: row.name?.trim() || null,
        appId: target.appId,
        agentId: target.appId,
        parentId: row.calling_session?.id ?? null,
        pinned: pinned.has(row.session_id),
        alive: Boolean(row.flags?.is_alive),
        archived: Boolean(row.archived_at),
        ownerUserId: row.owner_user_id ?? null,
        running: Boolean(row.flags?.is_running),
        isAutomation: isAutomationSession(row),
        activityAt: sessionActivityAt(row),
    }
}

/**
 * The sessions below the pins, read while child sessions show. A pin's tree follows the pin: it
 * ignores the rail's filters and recency window, so it is read by parent, not taken from the list.
 */
const sidebarPinnedSubtreeQueryAtomFamily = atomFamily((scopeId: string) =>
    atomWithQuery<SessionStream[]>((get) => {
        const projectId = get(projectIdAtom)
        return {
            ...pinnedSubtreeQueryOptions(
                projectId ?? "",
                get(pinnedSessionIdsAtom),
                get(sidebarSessionFiltersAtomFamily(scopeId)).childSessions,
            ),
            placeholderData: keepPreviousDataWithinProject<SessionStream[]>(scopeId, projectId),
        }
    }),
)

/**
 * Sessions the server-backed queries cannot show yet, contributed by the HOST.
 *
 * A session is created CLIENT-side; the server first hears about it when its first turn runs, and
 * even then the row carries no `references` until that turn lands — so `sessionOpenTarget` rejects
 * it and the queries above drop it. Until then the host's local store is the only place it exists.
 *
 * The host owns this because the local store is app state (chat tabs) that a package must not
 * reach into; `@agenta/navigation` only composes what it is given. Keying on "active" alone was
 * the bug behind Mahmoud's repro: switching tabs mid-first-turn dropped the RUNNING session's row
 * (and its spinner) until the turn finished and the server list could carry it.
 */
export const localSessionRefsAtom = atom<SessionSidebarRef[]>([])

/**
 * Every agent the catalog still lists, plus the builder, or `null` while the catalog loads. The
 * catalog excludes archived agents, so "absent here" IS "archived". The builder lives in code, not
 * in the catalog, and cannot be archived; its sessions show once its id has loaded. Requires an
 * UNPAGED catalog: a limit on `appWorkflowsListQueryAtom` would make every agent past the cap read
 * as archived and lose its sessions.
 */
const liveAgentIdsAtom = atom<ReadonlySet<string> | null>((get) => {
    const query = get(appWorkflowsListQueryAtom)
    if (!query.data) return null
    const ids = new Set((query.data.refs ?? []).map((ref: {id: string}) => ref.id))
    const builderId = get(builderAgentWorkflowIdAtom)
    if (builderId) ids.add(builderId)
    return ids
})

/** Each listed agent's name, by id, from the same unpaged catalog as `liveAgentIdsAtom`. */
const catalogAgentNamesAtom = atom<ReadonlyMap<string, string>>((get) => {
    const names = new Map<string, string>()
    for (const ref of get(appWorkflowsListQueryAtom).data?.refs ?? []) {
        if (ref.name) names.set(ref.id, ref.name)
    }
    return names
})

/**
 * The name an agent heading, a search row and the session header show: the artifact name, else
 * the catalog name while the artifact query loads. Accepts a workflow id or a revision id.
 */
export const agentDisplayNameAtomFamily = atomFamily((entityId: string) =>
    atom<string | null>((get) => {
        if (!entityId) return null
        return (
            get(workflowMolecule.selectors.artifactName(entityId)) ||
            get(catalogAgentNamesAtom).get(entityId) ||
            null
        )
    }),
)

/**
 * Drop sessions whose agent is no longer listed (#5944, #6457). A PIN is exempt, the same exemption
 * it gets from every other list rule.
 */
export const dropMissingAgentSessions = (
    refs: readonly SessionSidebarRef[],
    // `null` = catalog unanswered; an empty set would read as "all gone" and blank the rail.
    liveAgentIds: ReadonlySet<string> | null,
): SessionSidebarRef[] => {
    if (!liveAgentIds) return [...refs]
    const hidden = new Map<string, string | null>()
    const visible = refs.filter((ref) => {
        if (ref.pinned || !ref.appId || liveAgentIds.has(ref.appId)) return true
        hidden.set(ref.sessionId, ref.parentId ?? null)
        return false
    })
    if (!hidden.size) return visible
    // Keep the remaining tree connected across one or more archived agents.
    return visible.map((ref) => {
        if (!ref.underPin && !ref.pinned) return ref
        let parentId = ref.parentId
        for (let steps = 0; parentId && hidden.has(parentId) && steps < hidden.size; steps++)
            parentId = hidden.get(parentId)
        return parentId === ref.parentId ? ref : {...ref, parentId}
    })
}

/**
 * The rail's filters, applied to the rows the HOST contributes.
 *
 * Every filter is a server predicate, and a local row never went through the query — so without
 * this a chat stayed listed, and selected, under Automation or under another agent's filter. The
 * activity window is exempt: a session you have open is current by definition. A pin is exempt
 * from all of them.
 */
export const localSessionRefsMatching = (
    local: readonly SessionSidebarRef[],
    filters: SidebarSessionFilters,
    waitingIds: ReadonlySet<string>,
    underPins?: ReadonlySet<string>,
): SessionSidebarRef[] =>
    local.filter((ref) => {
        // A pin overrides the filters, here as in the pinned query.
        if (ref.pinned || underPins?.has(ref.sessionId)) return true
        // A client-created chat is never a trigger run.
        if (filters.type === "automation") return false
        if (filters.agentIds.length > 0) {
            if (!ref.agentId || !filters.agentIds.includes(ref.agentId)) return false
        }
        const waiting = waitingIds.has(ref.sessionId) || Boolean(ref.waiting)
        if (filters.status === "running") return ref.running
        if (filters.status === "waiting") return waiting
        if (filters.status === "idle") return !ref.running && !waiting && !ref.alive
        return true
    })

/**
 * Host-local rows lead the RECENT rows but never displace pins: pins are pulled to the top because
 * they are conversations you return to over days, and a session you happen to have open must not
 * push them down. A server row for the same session wins once it exists — it carries the resolved
 * open target and the liveness flags.
 */
export const withLocalSessions = (
    server: readonly SessionSidebarRef[],
    local: readonly SessionSidebarRef[],
): SessionSidebarRef[] => {
    const known = new Set(server.map((ref) => ref.sessionId))
    const fresh = local.filter((ref) => !known.has(ref.sessionId))
    const hosted = new Map(local.map((ref) => [ref.sessionId, ref]))
    // The server row wins on identity and LOSES on liveness: `is_running` is mirrored onto a row
    // this rail polls, so a turn running in this very browser read as idle until the poll caught
    // up — which is why only one session ever appeared to be running.
    const live = server.map((ref) => {
        const host = hosted.get(ref.sessionId)
        if (!host) return ref
        return {
            ...ref,
            running: ref.running || host.running,
            waiting: ref.waiting || host.waiting,
        }
    })
    const pinned = live.filter((ref) => ref.pinned)
    const rest = live.filter((ref) => !ref.pinned)
    // Deduped: a row key is its session id, so a session reaching this twice renders two rows that
    // BOTH match the selected key — the rail's white pill landing on rows nobody selected.
    return uniqueBySession([...pinned, ...fresh, ...rest])
}

/** First occurrence wins — the merge above already put every row in the order it should hold. */
const uniqueBySession = (refs: readonly SessionSidebarRef[]): SessionSidebarRef[] => {
    const seen = new Set<string>()
    const unique: SessionSidebarRef[] = []
    for (const ref of refs) {
        if (seen.has(ref.sessionId)) continue
        seen.add(ref.sessionId)
        unique.push(ref)
    }
    return unique
}

/**
 * The ids the SERVER lists for this scope, pins and pages included. A host reconciles its local
 * rows against it: a session the server carries no longer needs the local seam, and a local row
 * that outlived its server twin would resurface the session whenever it aged out of the window.
 */
export const sidebarServerSessionIdsAtomFamily = atomFamily((scopeId: string) =>
    atom<ReadonlySet<string>>((get) => {
        const ids = new Set<string>()
        for (const row of get(sidebarPinnedSessionsQueryAtomFamily(scopeId)).data ?? [])
            ids.add(row.session_id)
        for (const row of get(sidebarSessionsQueryAtomFamily(scopeId)).data ?? [])
            ids.add(row.session_id)
        for (const row of get(sidebarSessionsOlderQueryAtomFamily(scopeId)).data?.rows ?? [])
            ids.add(row.session_id)
        return ids
    }),
)

/**
 * The pinned sessions' rows, each in its freshest copy.
 *
 * The by-id pinned query is not the only read that returns a pinned session: the head window
 * returns it too whenever it passes the rail's filters. The head polls at the fast cadence while
 * any of its rows runs, but the pinned query speeds up only once one of its OWN rows already reads
 * as running. Taking the pinned query's copy alone left a pinned row idle while its turn ran, for
 * up to a minute, and a short turn never showed at all. So of the two copies, the one from the
 * read that answered last wins.
 *
 * A pin the pinned query has not returned yet (you pinned it a moment ago and the re-keyed read
 * is in flight) comes from the head or a loaded older page, so the row moves to Pinned at once
 * instead of vanishing until the read lands. The sessions page and the agent sidebar do the same.
 *
 * Once the pinned read for the current pin set has landed, though, it is the truth for the ids it
 * asked about: a pin it did not return was deleted, here or on another device. The older pages
 * never poll, so their copy would keep a deleted session on screen for good, and a head read that
 * answered before the pinned one is just as stale. Only a head read that answered later may still
 * add or update one of those ids. A pin past the 500-id cap was never asked about, so it keeps
 * every fallback.
 *
 * Filtered by the CURRENT pin set, not taken as the query left it: unpinning mints a new query
 * key, and the placeholder hands back the previous rows (forever, once the last pin goes and the
 * query disables), rows the recent window now returns too.
 */
export const pinnedSessionRows = ({
    pinned,
    queriedPinned,
    pinnedRows,
    pinnedAt,
    headRows,
    headAt,
    olderRows,
}: {
    pinned: ReadonlySet<string>
    /** The ids the pinned read asked for: `pinned`, capped at `MAX_SESSION_IDS_PER_QUERY`. */
    queriedPinned: ReadonlySet<string>
    pinnedRows: readonly SessionStream[]
    /** When the pinned query's data was fetched (`dataUpdatedAt`); 0 for placeholder data. */
    pinnedAt: number
    headRows: readonly SessionStream[]
    /** When the head query's data was fetched (`dataUpdatedAt`); 0 for placeholder data. */
    headAt: number
    olderRows: readonly SessionStream[]
}): SessionStream[] => {
    if (pinned.size === 0) return []
    // A landed pinned read (0 is placeholder or none) answers for the ids it asked about.
    const answered = (id: string) => pinnedAt > 0 && queriedPinned.has(id)
    const always = () => true
    const fallback = (id: string) => !answered(id)
    const byId = new Map<string, SessionStream>()
    const put = (rows: readonly SessionStream[], allowed: (id: string) => boolean) => {
        for (const row of rows)
            if (pinned.has(row.session_id) && allowed(row.session_id)) byId.set(row.session_id, row)
    }
    // Lowest precedence first: a later write replaces an earlier one. The older pages are never
    // polled, so their copy is only a stand-in until a polled read returns the session.
    put(olderRows, fallback)
    if (headAt > pinnedAt) {
        put(pinnedRows, always)
        put(headRows, always)
    } else {
        put(headRows, fallback)
        put(pinnedRows, always)
    }
    const activity = (row: SessionStream) =>
        new Date(row.updated_at ?? row.created_at ?? 0).getTime()
    // The order the pinned query itself returns: last activity first.
    return [...byId.values()].sort((a, b) => activity(b) - activity(a))
}

/**
 * Pinned sessions first, then their children when visible, then the rest by activity.
 *
 * Pins are pulled to the top rather than left in place because a pinned conversation is one you
 * return to over days — exactly what a recency-ordered list buries. The ordering is the only
 * signal: the list renders rows, not headings.
 */
const sidebarSessionRefsAtomFamily = atomFamily((scopeId: string) =>
    atom<SessionSidebarRef[]>((get) => {
        const filters = get(sidebarSessionFiltersAtomFamily(scopeId))
        const pinned = new Set(get(pinnedSessionIdsAtom))
        const waitingIds = new Set(get(sidebarWaitingIdsQueryAtomFamily(scopeId)).data ?? [])
        const pinnedQuery = get(sidebarPinnedSessionsQueryAtomFamily(scopeId))
        const headQuery = get(sidebarSessionsQueryAtomFamily(scopeId))
        const headData = headQuery.data ?? []
        const olderData = get(sidebarSessionsOlderQueryAtomFamily(scopeId)).data?.rows ?? []
        const pinnedRows = pinnedSessionRows({
            pinned,
            queriedPinned: new Set(queriedPinnedIds([...pinned])),
            pinnedRows: pinnedQuery.data ?? [],
            // Placeholder rows are a previous key's answer, and `null` is a failed read stored as a
            // success (`querySessions` does not throw). Neither speaks for which pins exist.
            pinnedAt:
                pinnedQuery.isPlaceholderData || pinnedQuery.data == null
                    ? 0
                    : pinnedQuery.dataUpdatedAt,
            headRows: headData,
            headAt:
                headQuery.isPlaceholderData || headQuery.data == null ? 0 : headQuery.dataUpdatedAt,
            olderRows: olderData,
        })
        // Pins are listed once, in their own group; the recent window drops them.
        const recentRows = headData.filter((row) => !pinned.has(row.session_id))

        // Pages past the head. They trail it, and `uniqueBySession` keeps the head's copy of any
        // row that has since climbed back into it.
        const olderRows = olderData.filter((row) => !pinned.has(row.session_id))

        // The pins' trees (`splitPinnedSubtree`), past every filter. Placed before the list's rows,
        // so `uniqueBySession` keeps this copy: the freshest of the head's and the subtree read's.
        const subtreeQuery = get(sidebarPinnedSubtreeQueryAtomFamily(scopeId))
        const {subtree, ids: underPins} = splitPinnedSubtree({
            listRows: headData,
            listAt: readAt(headQuery),
            ...pinnedSubtreeState(subtreeQuery, filters.childSessions),
            roots: pinnedRows.map((row) => row.session_id),
            pinnedIds: pinned,
        })

        const isRef = (ref: SessionSidebarRef | null): ref is SessionSidebarRef => ref !== null
        const server = [
            ...pinnedRows.map((row) => toSidebarRef(row, pinned)).filter(isRef),
            ...subtree.flatMap((row) => {
                const ref = toSidebarRef(row, pinned)
                return ref ? [{...ref, underPin: true}] : []
            }),
            ...recentRows.map((row) => toSidebarRef(row, pinned)).filter(isRef),
            ...olderRows.map((row) => toSidebarRef(row, pinned)).filter(isRef),
        ]
        const all = withLocalSessions(
            server,
            localSessionRefsMatching(get(localSessionRefsAtom), filters, waitingIds, underPins),
        )
        // "Idle" is `is_alive: false` on the server, which also matches a session whose turn ended
        // with a gate still open. That session is WAITING — the shared status rule ranks a gate
        // above liveness — so it is subtracted here. The only client-side narrowing in this file,
        // and a deliberate one: no server predicate can express "no open gate". A pin is exempt,
        // as it is from every filter.
        const narrowed =
            filters.status === "idle"
                ? all.filter((ref) => ref.pinned || ref.underPin || !waitingIds.has(ref.sessionId))
                : all
        // Archiving an agent has to take its conversations off the rail with it (#5944). Applied
        // to every scope, grouped or not: an archived agent's sessions are stale everywhere the
        // rail renders, not only where headings group them by agent.
        const merged = dropMissingAgentSessions(narrowed, get(liveAgentIdsAtom))

        // An ungrouped scope needs neither, and the artifactName read would subscribe it to the
        // workflow catalog it never asked for.
        if (!scopeGroups(scopeId)) return merged

        const groupBy = filters.groupBy
        const now = Date.now()
        // The owning agent's name (see `agentDisplayNameAtomFamily`).
        // The heading is resolved HERE, not in the entity's `getGroupKey`: that closure is not
        // reactive, so a `groupBy` change would not re-bucket the rows.
        const grouped = merged.map((ref) => {
            const named = {
                ...ref,
                // OR, not a replacement: a gate the host already knows about is open before the
                // interactions query has a row for it.
                waiting: waitingIds.has(ref.sessionId) || Boolean(ref.waiting),
                agentName: ref.agentId ? get(agentDisplayNameAtomFamily(ref.agentId)) : null,
            }
            const group = sidebarSessionGroup(named, groupBy, now)
            return {
                ...named,
                groupKey: group.key,
                groupLabel: group.label,
                groupRank: group.rank,
            }
        })

        const orderFor = get(sidebarManualOrdersAtom)
        return applyManualSessionOrder(grouped, orderFor)
    }),
)

/** The running sessions of a scope, before the tree hides any: what the talk pulses compare. */
export const sidebarSessionRunningIdsAtomFamily = atomFamily((scopeId: string) =>
    atom((get) =>
        get(sidebarSessionRefsAtomFamily(scopeId))
            .filter((ref) => ref.running)
            .map((ref) => ref.sessionId),
    ),
)

/** The rail's rows: in tree order under each heading while child sessions show. */
const sidebarSessionTreeRefsAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const refs = get(sidebarSessionRefsAtomFamily(scopeId))
        const filters = get(sidebarSessionFiltersAtomFamily(scopeId))
        if (!filters.childSessions) return refs
        const limit = sidebarSessionAgentHeadingLimit(scopeId)
        const orderFor = get(sidebarManualOrdersAtom)
        // A row in its heading's saved order stays where it was dragged, with its tree under it.
        const placed = new Set(
            refs
                .filter((ref) =>
                    orderFor(sidebarSessionZone(sidebarSessionGroupKey(ref))).includes(
                        ref.sessionId,
                    ),
                )
                .map((ref) => ref.sessionId),
        )
        return withSidebarSessionTree(refs, {
            collapsed: get(sidebarSessionTreeCollapsedAtomFamily(scopeId)),
            reported: get(sidebarSessionTreeReportedAtomFamily(scopeId)),
            focusId: get(sidebarSessionTreeFocusAtomFamily(scopeId)),
            placed,
            limitOf:
                limit === undefined
                    ? undefined
                    : (ref) =>
                          sidebarSessionGroupAgentId(sidebarSessionGroupKey(ref), filters.groupBy)
                              ? limit
                              : undefined,
        })
    }),
)

/**
 * Applies each heading's hand-arranged row order, heading by heading.
 *
 * Buckets keep their first-seen order — `groupedChildren` re-buckets anyway, and holding it steady
 * avoids gratuitous identity churn. A bucket with no saved zone (Pinned, Recent, any date heading)
 * passes through untouched, which is how "pins lead" survives.
 */
const applyManualSessionOrder = (
    rows: SessionSidebarRef[],
    orderFor: (zone: string) => string[],
): SessionSidebarRef[] => {
    const buckets = new Map<string, SessionSidebarRef[]>()
    for (const row of rows) {
        const key = row.groupKey ?? PINNED_GROUP_KEY
        const bucket = buckets.get(key)
        if (bucket) bucket.push(row)
        else buckets.set(key, [row])
    }
    let changed = false
    const out: SessionSidebarRef[] = []
    for (const [key, bucket] of buckets) {
        const order = orderFor(sidebarSessionZone(key))
        // Unseen rows place by activity: a newer one is a session you just started and leads; the
        // older ones a later page brings in trail, instead of hoisting over the arrangement.
        const sorted = order.length
            ? applyManualOrderByActivity(
                  bucket,
                  (row) => row.sessionId,
                  (row) => row.activityAt,
                  order,
              )
            : bucket
        if (sorted.some((row, index) => row !== bucket[index])) changed = true
        out.push(...sorted)
    }
    return changed ? out : rows
}

const UNASSIGNED_GROUP_KEY = "agent:none"

/** Below every other rank: pins lead under every grouping. Finite, so ranks subtract cleanly. */
const PINNED_GROUP_RANK = Number.MIN_SAFE_INTEGER

/** Above every other rank, for a bucket with no date to sort on. */
const UNDATED_GROUP_RANK = Number.MAX_SAFE_INTEGER

/** A heading, plus where it sorts — ascending, ties broken by label. */
interface SessionGroupBucket {
    key: string
    label: string
    rank: number
}

const DAY = 24 * 60 * 60 * 1000

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** Local midnight — the buckets are CALENDAR days, so 11pm last night is Yesterday, not Today. */
const startOfDay = (time: number) => {
    const date = new Date(time)
    date.setHours(0, 0, 0, 0)
    return date.getTime()
}

/**
 * One heading per DAY, named by its date.
 *
 * "Previous 7 days" told you a session was somewhere in a week — the one thing a date heading is
 * supposed to settle. Only today and yesterday keep words, because those are the two dates people
 * read faster as names. The year is added once it is not the current one.
 */
const dateBucket = (activityAt: string | null | undefined, now: number): SessionGroupBucket => {
    if (!activityAt) return {key: "date:unknown", label: "No activity", rank: UNDATED_GROUP_RANK}
    const at = new Date(activityAt)
    const day = startOfDay(at.getTime())
    // NEGATED so the newest day sorts first, in the one ascending order every grouping shares.
    const rank = -day
    const days = Math.round((startOfDay(now) - day) / DAY)
    if (days <= 0) return {key: "date:today", label: "Today", rank}
    if (days === 1) return {key: "date:yesterday", label: "Yesterday", rank}
    const year = at.getFullYear()
    const label = `${MONTHS[at.getMonth()]} ${at.getDate()}${
        year === new Date(now).getFullYear() ? "" : `, ${year}`
    }`
    // Keyed by the calendar day, not the label: two Augusts a year apart must not share a heading.
    return {key: `date:${year}-${at.getMonth() + 1}-${at.getDate()}`, label, rank}
}

/**
 * Which heading a row sits under.
 *
 * Pins always lead in their own heading, whichever grouping is active — a pinned conversation is
 * one you return to over days, exactly what any other ordering buries.
 */
export const sidebarSessionGroup = (
    ref: SessionSidebarRef,
    groupBy: SidebarSessionGroupBy,
    now: number,
): SessionGroupBucket => {
    if (ref.pinned || ref.underPin)
        return {key: PINNED_GROUP_KEY, label: "Pinned", rank: PINNED_GROUP_RANK}
    if (groupBy === "none") return {key: "recent", label: "Recent", rank: 1}
    if (groupBy === "date") return dateBucket(ref.activityAt, now)
    if (groupBy === "status") {
        // A gate ranks above liveness, the same rule the status FILTER applies — without its own
        // bucket a session waiting on you fell into Idle (or Live), where the amber dot contradicts
        // the heading. Order mirrors the filter: Running, Awaiting input, Live, Idle.
        if (ref.running) return {key: "status:running", label: "Running", rank: 0}
        if (ref.waiting) return {key: "status:waiting", label: "Awaiting input", rank: 1}
        return ref.alive
            ? {key: "status:live", label: "Live", rank: 2}
            : {key: "status:idle", label: "Idle", rank: 3}
    }
    // Agents share a rank and sort by name; only "No agent yet" is pushed past them.
    if (!ref.agentId) return {key: UNASSIGNED_GROUP_KEY, label: "No agent yet", rank: 1}
    // `||`, not `??`: an artifact whose name resolves to "" must still get a heading you can read.
    return {key: `agent:${ref.agentId}`, label: ref.agentName?.trim() || "Agent", rank: 0}
}

/** The agent a heading stands for, or nothing: Pinned and "No agent yet" are not agents. */
export const sidebarSessionGroupAgentId = (
    key: string,
    groupBy: SidebarSessionGroupBy,
): string | undefined =>
    groupBy === "agent" && key.startsWith("agent:") && key !== UNASSIGNED_GROUP_KEY
        ? key.slice("agent:".length)
        : undefined

/** Ascending by rank, ties broken by label. */
const compareGroups = (a: {label: string; rank: number}, b: {label: string; rank: number}) =>
    a.rank - b.rank || a.label.localeCompare(b.label)

/** The entity reads the bucket off the row — resolved upstream, so a `groupBy` change flows. */
export const sidebarSessionGroupKey = (ref: SessionSidebarRef): string =>
    ref.groupKey ?? PINNED_GROUP_KEY

/**
 * Which zones each grouping offers.
 *
 * Module-level constants, NOT built inline: `withEntityGroups` spreads this object into the source
 * and `useMobileNavItems` memoizes on its identity, so a fresh closure per evaluation would defeat
 * that memo. Date and flat groupings offer nothing — their order MEANS something (a calendar, an
 * activity run), and overriding it would make the heading lie.
 */
export const SESSION_REORDER_ZONES: Partial<Record<SidebarSessionGroupBy, SidebarEntityReorder>> = {
    agent: {
        // The headings' own zone — nothing else arranges agents in the rail.
        groupZone: SIDEBAR_AGENT_GROUP_ZONE,
        // Keyed as the heading is, like the status headings. Nothing else writes this zone, so
        // there is no id shape to agree with.
        groupId: (key) =>
            key.startsWith("agent:") && key !== UNASSIGNED_GROUP_KEY ? key : undefined,
        rowZone: (key) =>
            key.startsWith("agent:") && key !== UNASSIGNED_GROUP_KEY
                ? sidebarSessionZone(key)
                : undefined,
    },
    status: {
        groupZone: SIDEBAR_STATUS_GROUP_ZONE,
        // Pinned leads under every grouping and is not a status; it is not the user's to move.
        groupId: (key) => (key.startsWith("status:") ? key : undefined),
        rowZone: (key) => (key.startsWith("status:") ? sidebarSessionZone(key) : undefined),
    },
}

/**
 * The group headings the Sessions rows sit under, in a fixed order: Pinned first, then whatever
 * the grouping ranks. Ordering only — `resolveChildren` owns the row cap, so a group whose rows
 * all fall outside it is dropped there rather than here.
 */
export const sidebarSessionGroupsAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const refs = get(sidebarSessionRefsAtomFamily(scopeId))
        const labels = new Map<string, {label: string; rank: number}>()
        for (const ref of refs) {
            const key = sidebarSessionGroupKey(ref)
            if (!labels.has(key)) {
                labels.set(key, {label: ref.groupLabel ?? "Other", rank: ref.groupRank ?? 0})
            }
        }
        const groupBy = get(sidebarSessionFiltersAtomFamily(scopeId)).groupBy
        // Under AGENT grouping, order the headings by chat-session count, so the busiest agent
        // leads rather than the alphabetical first. Frozen per page load, so headings do not
        // reshuffle as you work. Pinned still leads and "No agent yet" still trails (their
        // ranks are untouched).
        if (groupBy === "agent") {
            const ranks = get(sidebarAgentCountsAtomFamily(scopeId))
            for (const [key, bucket] of labels) {
                if (!key.startsWith("agent:") || key === UNASSIGNED_GROUP_KEY) continue
                // NEGATED so more sessions sorts first, in the one ascending order compareGroups uses.
                bucket.rank = -(ranks.get(key.slice("agent:".length)) ?? 0)
            }
        }
        // SORTED, not first-seen: the rows arrive in activity order, so taking their order made the
        // headings reshuffle every time you worked in a session. Only the rows under a heading move.
        const sorted: SidebarEntityGroup[] = [...labels]
            .sort(([, a], [, b]) => compareGroups(a, b))
            .map(([key, {label}]) => ({
                key,
                label,
                agentId: sidebarSessionGroupAgentId(key, groupBy),
            }))
        // Only the status headings are hand-arrangeable. Pinned is not a status and never moves;
        // agent headings arrange through the shared agent rank instead, so they are already sorted.
        const headingZone = SESSION_REORDER_ZONES[groupBy]?.groupZone
        const all = headingZone
            ? [
                  // Pinned leads under every grouping and is not the user's to move.
                  ...sorted.filter((group) => group.key === PINNED_GROUP_KEY),
                  ...applyManualOrder(
                      sorted.filter((group) => group.key !== PINNED_GROUP_KEY),
                      (group) => group.key,
                      get(sidebarManualOrderAtomFamily(headingZone)),
                      "trail",
                  ),
              ]
            : sorted
        // "None" still separates the pins — a pinned conversation is one you keep coming back to,
        // and burying it in the run of recent rows is what the heading exists to prevent. With no
        // pins there is nothing to separate, so the list goes fully flat.
        //
        // ALL of the row keys or NONE of them: `groupedChildren` renders group by group and drops
        // any row whose key it was not given, so emitting just the pinned group hid every other
        // row (the rail showed pins alone). Rows carry `pinned` or `recent` under this grouping,
        // and both are in `labels` already — the filter below only decides between the two.
        const groups: SidebarEntityGroup[] =
            groupBy === "none" && !labels.has(PINNED_GROUP_KEY) ? [] : all
        const dirty = get(sidebarSessionFiltersDirtyAtomFamily(scopeId))
        // A failed read below the pins keeps every row and says so under Pinned, with Retry. A
        // failed background refetch keeps the tree it had, so it is not an error on screen.
        const subtree = get(sidebarPinnedSubtreeQueryAtomFamily(scopeId))
        const {subtreeFailed} = pinnedSubtreeState(
            subtree,
            get(sidebarSessionFiltersAtomFamily(scopeId)).childSessions,
        )
        // Headings open by default; the stored set is what you folded, and it survives a
        // regrouping because it holds no grouping's keys of its own.
        const toggled = new Set(get(sidebarSessionToggledGroupsAtomFamily(scopeId)))
        return {
            groups,
            collapsedKeys: groups.filter((g) => toggled.has(g.key)).map((g) => g.key),
            // Say WHY the group is empty: with a filter on, "No sessions" reads as "you have none".
            emptyLabel: dirty ? "No sessions match these filters" : undefined,
            reorder: SESSION_REORDER_ZONES[groupBy],
            groupError: subtreeFailed
                ? {groupKey: PINNED_GROUP_KEY, onRetry: () => void subtree.refetch()}
                : undefined,
        }
    }),
)

export const sidebarSessionsListAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const query = get(sidebarSessionsQueryAtomFamily(scopeId))
        const pinnedQuery = get(sidebarPinnedSessionsQueryAtomFamily(scopeId))
        const hasPins = get(pinnedSessionIdsAtom).length > 0
        // A failed pin fetch must surface: the recent window excludes pinned ids, so silence here
        // would just make the pinned sessions vanish.
        const pinnedFailed = hasPins && pinnedQuery.isError
        const data = get(sidebarSessionTreeRefsAtomFamily(scopeId))
        return {
            data,
            // Only pending with nothing to show. Pinning a session mints a NEW pinned-query key,
            // and reporting that first flight as pending emptied the whole rail for a frame —
            // every row vanished and came back reordered.
            isPending: (query.isPending || (hasPins && pinnedQuery.isPending)) && !data.length,
            isError: query.isError || pinnedFailed,
            error: query.error ?? (pinnedFailed ? pinnedQuery.error : null) ?? null,
        }
    }),
)

/**
 * Is the Sessions group open enough to read its list from outside it?
 *
 * `alwaysOpen` HAS to be in this test: Sessions is rendered always-open on desktop, so its key is
 * never written to the persisted open set — reading only that set left the Agent facet with no
 * options to offer. `idleReadyAtom` holds every such read until after first paint.
 */
const sessionsGroupOpen = (get: Getter, scopeId: string): boolean => {
    const alwaysOpen = get(sidebarAlwaysOpenGroupsAtomFamily(scopeId)).includes(
        SESSIONS_SIDEBAR_KEY,
    )
    const inlineOpen = (get(sidebarOpenGroupsAtomFamily(scopeId)) ?? []).includes(
        SESSIONS_SIDEBAR_KEY,
    )
    const popupOpen = get(sidebarPopupGroupsAtomFamily(scopeId)).includes(SESSIONS_SIDEBAR_KEY)
    return (alwaysOpen || inlineOpen || popupOpen) && get(idleReadyAtom)
}

/**
 * Is the Sessions filter menu open? The Agent facet's catalog hangs off this rather than off the
 * group, because the Sessions group is always open and so gates nothing.
 */
const sessionFilterMenuOpen = (get: Getter, scopeId: string): boolean =>
    get(sidebarOpenFilterMenusAtomFamily(scopeId)).includes(SESSIONS_SIDEBAR_KEY) &&
    get(idleReadyAtom)

/** The window the agent ranking counts over. The server caps a page at 200; a project with more
 * sessions than this ranks its long tail by catalog order, which is stable and good enough. */
const AGENT_RANK_WINDOW = 200

/**
 * Every agent's sessions, UNFILTERED — the query that ranks the agent headings.
 *
 * Its own request, not the rail's rows: the rail's list carries the session filters, so ranking
 * off it let a filter (one agent, one status, a narrower window) reorder the headings — a filter
 * is not a use. Project-scoped, origin-agnostic, no activity floor.
 *
 * FROZEN per page load — `staleTime`/`gcTime: Infinity`, no focus refetch, no interval — so the
 * order an agent lives at does not shift while you work: a new session bumps nothing until you
 * reload. Agents are spatial memory, and a list that reshuffles under you loses that. Gated like
 * the facet, so a closed Sessions group fetches nothing.
 */
const sidebarAgentActivityQueryAtomFamily = atomFamily((scopeId: string) =>
    atomWithQuery<SessionStream[] | null>((get) => {
        const projectId = get(projectIdAtom)
        return {
            queryKey: ["sidebar-agent-activity", projectId],
            queryFn: ({signal}) =>
                querySessions({
                    projectId: projectId ?? "",
                    includeArchived: false,
                    // CHATS only, not trigger runs: an agent that fires on a schedule would
                    // otherwise rank on runs you never created, mismatching the handful of
                    // conversations you actually had with it.
                    excludeOrigins: ["trigger"],
                    limit: AGENT_RANK_WINDOW,
                    order: "descending",
                    abortSignal: signal,
                    lowPriority: true,
                }),
            enabled: Boolean(projectId) && sessionsGroupOpen(get, scopeId),
            staleTime: Infinity,
            gcTime: Infinity,
            refetchOnWindowFocus: false,
        }
    }),
)

/**
 * `agentId -> chat-session count`, ranking the agent headings by how much you actually work
 * with each agent.
 *
 * CHATS only — the query above excludes trigger runs — so an automation-heavy agent ranks on the
 * conversations you had, not the runs a schedule fired. A busy agent leads, the count barely moves
 * session to session (stable, unlike recency), and an agent with no chat keeps catalog order at
 * the bottom — a new one appends rather than jumping in. Counted over the frozen window above.
 */
export const agentSessionCounts = (rows: readonly SessionStream[]): ReadonlyMap<string, number> => {
    const counts = new Map<string, number>()
    for (const row of rows) {
        const agentId = sessionOpenTarget(row)?.appId
        if (!agentId) continue
        counts.set(agentId, (counts.get(agentId) ?? 0) + 1)
    }
    return counts
}

/** Chat-session counts alone — the DEFAULT order, before anyone has arranged anything. */
export const sidebarAgentCountsAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => agentSessionCounts(get(sidebarAgentActivityQueryAtomFamily(scopeId)).data ?? [])),
)

/** Pages the rail may load on its own; past them a scroll asks, as before. */
export const MAX_AUTO_SESSION_PAGES = 3

/**
 * The agents the rail should show a section for but has no row of yet: agents with a chat inside
 * the rail's activity window (from the ranking query, newest 200 chats), minus the agents the
 * agent filter leaves out and the agents already loaded.
 *
 * Under agent grouping each agent section shows a few rows, so a first page full of one busy
 * agent's sessions draws a rail too short to scroll, and a scroll is the only other way to ask
 * for the next page.
 */
export const hasUnloadedAgent = ({
    chats,
    loadedRefs,
    agentFilter,
    oldest,
}: {
    chats: readonly SessionStream[]
    loadedRefs: readonly SessionSidebarRef[]
    agentFilter: readonly string[]
    /** The rail's activity floor (ISO), or undefined for no floor. */
    oldest?: string
}): boolean => {
    const loaded = new Set(loadedRefs.map((ref) => ref.agentId))
    const floor = oldest ? Date.parse(oldest) : null
    for (const row of chats) {
        const agentId = sessionOpenTarget(row)?.appId
        if (!agentId || loaded.has(agentId)) continue
        if (agentFilter.length > 0 && !agentFilter.includes(agentId)) continue
        const activity = Date.parse(row.updated_at ?? row.created_at ?? "")
        if (floor !== null && !(activity >= floor)) continue
        return true
    }
    return false
}

/**
 * Should the rail ask for the next page now, without a scroll? Only for the default list shape
 * the ranking query can speak for (agent grouping, chats, any status), only while an agent with
 * a chat in the window has no row yet, and for at most `MAX_AUTO_SESSION_PAGES` pages.
 */
export const sidebarSessionsNeedNextPageAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const filters = get(sidebarSessionFiltersAtomFamily(scopeId))
        if (filters.groupBy !== "agent" || filters.type !== "chat" || filters.status !== "all")
            return false
        if (get(sidebarSessionPageCountAtomFamily(scopeId)) >= MAX_AUTO_SESSION_PAGES) return false
        // Not mid-drag (a page then is a no-op; this turns true again after the drop), and not
        // from a previous filter's rows still shown as placeholder: the tail boundary is taken
        // from the head and would come from the wrong list.
        if (get(sidebarReorderActiveAtom)) return false
        if (get(sidebarSessionsQueryAtomFamily(scopeId)).isPlaceholderData) return false
        const paging = get(sidebarSessionPagingAtomFamily(scopeId))
        if (!paging.hasMore || paging.isLoadingMore || paging.isError) return false
        const live = get(liveAgentIdsAtom)
        const chats = (get(sidebarAgentActivityQueryAtomFamily(scopeId)).data ?? []).filter(
            (row) => {
                const agentId = sessionOpenTarget(row)?.appId
                return Boolean(agentId) && (live === null || live.has(agentId as string))
            },
        )
        return hasUnloadedAgent({
            chats,
            loadedRefs: get(sidebarSessionRefsAtomFamily(scopeId)),
            agentFilter: filters.agentIds,
            oldest: sidebarSessionRequestFilters(filters).oldest,
        })
    }),
)

/**
 * Agents the filter can narrow to, from the project's agent catalog.
 *
 * Gated on the FILTER MENU being open, not on the Sessions group. The group is `alwaysOpen`, so a
 * group-level gate is always true and this pulled the whole agent catalog on every sidebar mount,
 * on every page — the catalog costs a revision fetch per workflow, and nothing on screen needed it
 * until someone opened the menu. Derived from the catalog rather than from the loaded sessions on
 * purpose — options taken from the current rows would collapse to one entry as soon as a filter
 * applied.
 */
export const sidebarSessionAgentOptionsAtomFamily = atomFamily((scopeId: string) =>
    atom<{value: string; label: string}[]>((get) => {
        if (!sessionFilterMenuOpen(get, scopeId)) return []

        const agents = get(agentWorkflowsListQueryStateAtom)
        const options = agents.data.map((agent) => ({
            value: agent.id,
            label: agent.name || agent.slug || "Untitled agent",
        }))
        // The builder is not in the catalog, but the sidebar lists its chats: offer it too.
        const builderId = get(builderAgentWorkflowIdAtom)
        if (builderId && !options.some((option) => option.value === builderId)) {
            options.push({
                value: builderId,
                label: get(agentDisplayNameAtomFamily(builderId)) || "Builder",
            })
        }
        return options
    }),
)

/**
 * Is the Agent facet's catalog still resolving?
 *
 * Deferring the fetch to menu-open means the facet is briefly empty, and an empty facet reads as
 * "this project has no agents". The menu renders a placeholder off this instead. Gated the same
 * way, so reading it never starts the fetch either.
 */
export const sidebarSessionAgentOptionsPendingAtomFamily = atomFamily((scopeId: string) =>
    atom<boolean>((get) => {
        if (!sessionFilterMenuOpen(get, scopeId)) return false
        return get(agentWorkflowsListQueryStateAtom).isPending
    }),
)

/**
 * Does this project hold any session at all, BEFORE the rail's filters?
 *
 * The defaults are themselves filters (`activity: "7d"`, `type: "chat"`), so an empty rail with
 * clean filters does not mean an empty project. Answered off the unfiltered ranking query, which
 * a rendered Sessions group already subscribes.
 */
export const sidebarHasAnySessionAtomFamily = atomFamily((scopeId: string) =>
    atom((get) => {
        const query = get(sidebarAgentActivityQueryAtomFamily(scopeId))
        return {
            any: (query.data?.length ?? 0) > 0,
            // Unknown yet: a control must not disappear on a question we have not answered.
            pending: query.isPending,
        }
    }),
)

/** Open state for the rail's session search. One rail per app, so one atom rather than a family. */
export const sidebarSessionSearchOpenAtom = atom(false)

/** A palette lists what you can pick at a glance, not a page you scroll. */
const SEARCH_RESULT_LIMIT = 8

/** Long enough to swallow a typed word, short enough that a pause feels answered. */
const SEARCH_DEBOUNCE_MS = 250

/** What is in the box right now — the input renders this, and it changes on every keystroke. */
const searchInputAtom = atom("")

/** What the request asks for. Trails the box by `SEARCH_DEBOUNCE_MS` so typing a word costs
 * one search rather than one per character. */
const searchTermAtom = atom("")

// One rail per app, so one timer. Cleared before each reschedule, so only the last keystroke fires.
let searchDebounce: ReturnType<typeof setTimeout> | undefined

/** What is typed into it. Cleared with the overlay, so a reopen starts empty. */
export const sidebarSessionSearchQueryAtom = atom(
    (get) => get(searchInputAtom),
    (_get, set, next: string) => {
        set(searchInputAtom, next)
        if (searchDebounce) clearTimeout(searchDebounce)
        // An emptied box answers immediately: there is no request to wait for.
        if (!next.trim()) {
            set(searchTermAtom, "")
            return
        }
        searchDebounce = setTimeout(() => set(searchTermAtom, next), SEARCH_DEBOUNCE_MS)
    },
)

/**
 * Search over the project's sessions, answered by the SERVER.
 *
 * Filtering the rail's own window would search the last fifty rows and call the rest missing —
 * which is exactly the case a search exists for. `enabled` keeps a closed (or empty) palette from
 * issuing anything.
 */
const sessionSearchQueryAtom = atomWithQuery((get) => {
    const projectId = get(projectIdAtom)
    const search = get(searchTermAtom).trim()
    return {
        queryKey: ["sidebar-session-search", projectId, search],
        queryFn: ({signal}: {signal: AbortSignal}) =>
            querySessions({
                projectId: projectId as string,
                search,
                // The rail never lists archived sessions; neither does its search.
                includeArchived: false,
                limit: SEARCH_RESULT_LIMIT,
                abortSignal: signal,
            }),
        enabled: Boolean(projectId) && search.length > 0,
        staleTime: 30_000,
        // Hold the previous rows while the next keystroke resolves, so the list does not blink.
        // Within the SAME project only: the key carries the project, and across a switch this
        // would paint the previous project's sessions into the palette.
        placeholderData: (
            previous: SessionStream[] | null | undefined,
            previousQuery?: {queryKey: readonly unknown[]},
        ) => (previousQuery?.queryKey[1] === projectId ? previous : undefined),
    }
})

const NO_PINS: ReadonlySet<string> = new Set()

/** Search hits as rail rows: same glyph rules, same "archived agent takes its sessions" rule. */
export const sidebarSessionSearchResultsAtom = atom<SessionSidebarRef[]>((get) => {
    const rows = get(sessionSearchQueryAtom).data ?? []
    // Before the reads below, not after: `liveAgentIdsAtom` mounts the UNPAGED agent catalog, and
    // a closed palette must not pull it — the grouped source above skips it for the same reason.
    if (rows.length === 0) return []
    const refs = rows
        .map((row) => toSidebarRef(row, NO_PINS as Set<string>))
        .filter((ref): ref is SessionSidebarRef => ref !== null)
    return dropMissingAgentSessions(refs, get(liveAgentIdsAtom)).map((ref) => ({
        ...ref,
        agentName: ref.agentId ? get(agentDisplayNameAtomFamily(ref.agentId)) : null,
    }))
})

/**
 * Whether the palette is still working towards an answer for what is in the box.
 *
 * The debounce counts: between a keystroke and the request the query is idle on the PREVIOUS
 * term, and without this the palette would announce "No sessions match" for a search it has not
 * run yet.
 */
export const sidebarSessionSearchLoadingAtom = atom((get) => {
    const typed = get(searchInputAtom).trim()
    if (!typed) return false
    if (typed !== get(searchTermAtom).trim()) return true
    const query = get(sessionSearchQueryAtom)
    return query.isFetching && query.data == null
})
