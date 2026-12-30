import {
    livenessPollInterval,
    querySessionsFlatPage,
    type QuerySessionsParams,
    type SessionStream,
} from "@agenta/entities/session"
import {actionableInteractionsQueryOptions, pinnedSessionIdsAtom} from "@agenta/sessions/state"
import {idleReadyAtom, projectIdAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery, queryClientAtom} from "jotai-tanstack-query"

import {sidebarReorderActiveAtom} from "../reorder"

import {ACTIVITY_HOURS, sessionFiltersAtomFamily, type SessionFilters} from "./sessionFilters"

/** The server answers 422 above these. */
const MAX_SESSION_PAGE = 200
const MAX_SESSION_IDS = 500

const PAGE_SIZE = 50
/** One agent's sidebar starts short and asks before it shows more. */
const AGENT_FIRST_PAGE = 20
/** Every reload reads each older page again, so the list stops growing here. */
const MAX_OLDER_PAGES = 12
const IDLE_POLL_MS = 60_000

/** Fast while a listed session runs, slow otherwise. */
export const sessionsPollInterval = (rows: SessionStream[] | null | undefined) =>
    livenessPollInterval(rows, {idle: IDLE_POLL_MS})

/** Sorted, so a reordered answer keeps the same query; capped, or the server refuses it. */
const sessionIdsParam = (ids: Iterable<string>) =>
    [...new Set(ids)].sort().slice(0, MAX_SESSION_IDS)

/** The filters that decide which sessions show; grouping only arranges them. */
type ListFilters = Omit<SessionFilters, "groupBy">

type SessionPredicates = Pick<
    QuerySessionsParams,
    | "flags"
    | "origin"
    | "excludeOrigins"
    | "oldest"
    | "sessionIds"
    | "excludeSessionIds"
    | "archivedOnly"
    | "includeArchived"
>

/**
 * The filters as server predicates: a filter on the rows already here would filter the page, not
 * the list. "Waiting" and "Idle" need `waitingIds`: the server's idle also matches a session with
 * an open question. Null while that list loads.
 */
const sessionPredicates = (
    filters: ListFilters,
    waitingIds: readonly string[] | null,
): SessionPredicates | null => {
    const waiting = filters.status === "waiting"
    const idle = filters.status === "idle"
    if ((waiting || idle) && !waitingIds) return null
    const hours = ACTIVITY_HOURS[filters.activity]
    const ids = sessionIdsParam(waitingIds ?? [])
    return {
        flags: idle
            ? {is_alive: false}
            : filters.status === "running"
              ? {is_running: true}
              : undefined,
        origin: filters.type === "automation" ? "trigger" : undefined,
        excludeOrigins: [
            ...(filters.type === "chat" ? (["trigger"] as const) : []),
            ...(filters.childSessions ? [] : (["calling_session"] as const)),
        ],
        oldest: hours ? new Date(Date.now() - hours * 3_600_000).toISOString() : undefined,
        sessionIds: waiting ? ids : undefined,
        excludeSessionIds: idle && ids.length ? ids : undefined,
        includeArchived: false,
        archivedOnly: filters.archivedOnly || undefined,
    }
}

interface SessionPage {
    rows: SessionStream[]
    /** How many match in all; null where nobody asked. */
    total: number | null
    /** The server has more below the last row. Not `rows.length`: an unknown row is dropped. */
    more: boolean
    /**
     * Where the older pages start: halfway in, so the sessions that newer ones push out of this
     * page are in them.
     */
    middle: string | null
}

const middleOf = (rows: readonly SessionStream[]) => {
    const row = rows[Math.floor(rows.length / 2)]
    return row?.updated_at ?? row?.created_at ?? null
}

/** Up to `pages` pages below `newest`, on the server's own cursor. Throws, so a failure shows. */
const readPages = async (
    params: QuerySessionsParams,
    {pages, newest, size = PAGE_SIZE}: {pages: number; newest?: string; size?: number},
): Promise<SessionPage> => {
    const rows: SessionStream[] = []
    let total: number | null = null
    let cursor: {newest?: string; next?: string} = {newest}
    for (let page = 0; page < pages; page++) {
        const result = await querySessionsFlatPage({
            ...params,
            ...cursor,
            limit: size,
            order: "descending",
            lowPriority: true,
        })
        if (!result) throw new Error("The session list did not load")
        rows.push(...result.sessions)
        total ??= result.total ?? null
        const next = result.windowing?.next
        if (result.count < size || !next) return {rows, total, more: false, middle: middleOf(rows)}
        cursor = {newest: result.windowing?.newest ?? undefined, next}
    }
    return {rows, total, more: true, middle: middleOf(rows)}
}

const activityOf = (row: SessionStream) => Date.parse(row.updated_at ?? row.created_at ?? "") || 0
export const byActivity = (a: SessionStream, b: SessionStream) => activityOf(b) - activityOf(a)

/** One read per agent: the server matches a session to every reference it is given, not to any. */
const readByAgents = async (
    agentIds: readonly string[],
    read: (references?: {id: string}[]) => Promise<SessionPage>,
): Promise<SessionPage> => {
    if (agentIds.length === 0) return read()
    if (agentIds.length === 1) return read([{id: agentIds[0]}])
    const pages = await Promise.all(agentIds.map((id) => read([{id}])))
    const unfinished = pages.filter((page) => page.more)
    const byId = new Map(pages.flatMap((page) => page.rows).map((row) => [row.session_id, row]))
    return {
        rows: [...byId.values()].sort(byActivity),
        total: null,
        more: unfinished.length > 0,
        // One start for every agent: the newest, or a busy agent's rows would be skipped.
        middle:
            unfinished
                .flatMap((page) => page.middle ?? [])
                .sort((a, b) => Date.parse(b) - Date.parse(a))
                .at(0) ?? null,
    }
}

/** The sessions with an open question or approval. */
export const waitingSessionIdsQueryAtom = atomWithQuery<string[]>((get) => {
    const projectId = get(projectIdAtom)
    const queryClient = get(queryClientAtom)
    return {
        queryKey: ["sidebar-sessions-waiting", projectId],
        queryFn: async () => {
            const rows = await queryClient.fetchQuery(
                actionableInteractionsQueryOptions(projectId ?? ""),
            )
            if (!rows) throw new Error("The waiting sessions did not load")
            return sessionIdsParam(rows.map((row) => row.session_id))
        },
        enabled: Boolean(projectId) && get(idleReadyAtom),
        staleTime: 10_000,
        refetchInterval: (query) => (query.state.data?.length ? 15_000 : 30_000),
        refetchOnWindowFocus: true,
    }
})

/** One agent's sidebar: its own filters, so they never narrow the main list. */
const AGENT_SCOPE = "agent-sidebar:"
export const agentSessionsScope = (agentId: string) => `${AGENT_SCOPE}${agentId}`
export const agentOfScope = (scope: string) =>
    scope.startsWith(AGENT_SCOPE) ? scope.slice(AGENT_SCOPE.length) : null

/** What both reads of a list share. The key names the question; a new one starts at one page. */
const listRequestAtomFamily = atomFamily((scope: string) =>
    atom((get) => {
        const projectId = get(projectIdAtom)
        const agentId = agentOfScope(scope)
        const {groupBy: _view, ...stored} = get(sessionFiltersAtomFamily(scope))
        const filters: ListFilters = agentId ? {...stored, agentIds: [agentId]} : stored
        const usesWaiting = filters.status === "waiting" || filters.status === "idle"
        const waitingIds = usesWaiting ? (get(waitingSessionIdsQueryAtom).data ?? null) : null
        return {
            projectId,
            filters,
            usesWaiting,
            waitingIds,
            firstPage: agentId ? AGENT_FIRST_PAGE : PAGE_SIZE,
            includeTotal: Boolean(agentId),
            key: JSON.stringify([projectId, filters]),
        }
    }),
)

/** The list asks who waits, and that did not load. */
export const waitingFailedAtomFamily = atomFamily((scope: string) =>
    atom(
        (get) =>
            get(listRequestAtomFamily(scope)).usesWaiting &&
            get(waitingSessionIdsQueryAtom).isError,
    ),
)

/** The previous rows stay on screen for a new filter, never for another project. */
export const keepWithinProject =
    <T>(projectId: string | null) =>
    (previous: T | undefined, query?: {queryKey: readonly unknown[]}) =>
        query?.queryKey[1] === projectId ? previous : undefined

export const latestSessionsQueryAtomFamily = atomFamily((scope: string) =>
    atomWithQuery<SessionPage>((get) => {
        const {projectId, filters, usesWaiting, waitingIds, firstPage, includeTotal} = get(
            listRequestAtomFamily(scope),
        )
        return {
            queryKey: ["sidebar-sessions", projectId, "latest", filters, waitingIds, firstPage],
            // No abort signal: a remounted sidebar joins the read in flight.
            queryFn: () =>
                readByAgents(filters.agentIds, (references) =>
                    readPages(
                        {
                            projectId: projectId ?? "",
                            references,
                            includeTotal,
                            ...sessionPredicates(filters, waitingIds),
                        },
                        {pages: 1, size: firstPage},
                    ),
                ),
            enabled:
                Boolean(projectId) && get(idleReadyAtom) && (!usesWaiting || waitingIds !== null),
            placeholderData: keepWithinProject<SessionPage>(projectId),
            retry: false,
            staleTime: 30_000,
            refetchInterval: (query) => sessionsPollInterval(query.state.data?.rows),
            refetchOnWindowFocus: true,
        }
    }),
)

/** Pages past the first, and where they start: fixed, or each new session would read them again. */
const olderPagesAtomFamily = atomFamily((_scope: string) =>
    atom<{key: string; pages: number; newest: string} | null>(null),
)

const currentOlderPagesAtomFamily = atomFamily((scope: string) =>
    atom((get) => {
        const older = get(olderPagesAtomFamily(scope))
        return older?.key === get(listRequestAtomFamily(scope)).key ? older : null
    }),
)

/** Not polled: a session that did something is in the first page again. */
export const olderSessionsQueryAtomFamily = atomFamily((scope: string) =>
    atomWithQuery<SessionPage>((get) => {
        const {projectId, filters, waitingIds} = get(listRequestAtomFamily(scope))
        const older = get(currentOlderPagesAtomFamily(scope))
        return {
            queryKey: ["sidebar-sessions", projectId, "older", filters, waitingIds, older],
            queryFn: ({signal}) =>
                readByAgents(filters.agentIds, (references) =>
                    readPages(
                        {
                            projectId: projectId ?? "",
                            references,
                            ...sessionPredicates(filters, waitingIds),
                            abortSignal: signal,
                        },
                        {pages: older?.pages ?? 0, newest: older?.newest},
                    ),
                ),
            enabled: Boolean(projectId) && older !== null,
            // One more page keeps the rows above it; another filter's rows go at once.
            placeholderData: (previous: SessionPage | undefined) =>
                older && older.pages > 1 ? previous : undefined,
            retry: false,
            staleTime: 30_000,
            refetchOnWindowFocus: false,
        }
    }),
)

export type SessionPaging = "end" | "more" | "loading" | "failed"

export const sessionPagingAtomFamily = atomFamily((scope: string) =>
    atom((get): SessionPaging => {
        const older = get(currentOlderPagesAtomFamily(scope))
        const latest = get(latestSessionsQueryAtomFamily(scope))
        if (!older) return latest.data?.more ? "more" : "end"
        const query = get(olderSessionsQueryAtomFamily(scope))
        if (query.isFetching) return "loading"
        if (query.isError) return "failed"
        return query.data?.more && older.pages < MAX_OLDER_PAGES ? "more" : "end"
    }),
)

/** Asks for one more page, or again for the one that failed. Never while a row is dragged. */
export const loadOlderSessionsAtomFamily = atomFamily((scope: string) =>
    atom(null, (get, set) => {
        if (get(sidebarReorderActiveAtom)) return
        const paging = get(sessionPagingAtomFamily(scope))
        if (paging === "failed") {
            void get(olderSessionsQueryAtomFamily(scope)).refetch()
            return
        }
        if (paging !== "more") return
        const older = get(currentOlderPagesAtomFamily(scope))
        const latest = get(latestSessionsQueryAtomFamily(scope))
        // The rows on screen are still another filter's.
        if (latest.isPlaceholderData) return
        const newest = older?.newest ?? latest.data?.middle
        if (!newest) return
        set(olderPagesAtomFamily(scope), {
            key: get(listRequestAtomFamily(scope)).key,
            pages: (older?.pages ?? 0) + 1,
            newest,
        })
    }),
)

interface PinnedRead {
    ids: string[]
    rows: SessionStream[]
}

/** Pins are read by id with no filter: the person asked to keep them in reach. */
export const pinnedSessionsQueryAtom = atomWithQuery<PinnedRead>((get) => {
    const projectId = get(projectIdAtom)
    const ids = sessionIdsParam(get(pinnedSessionIdsAtom))
    return {
        queryKey: ["sidebar-sessions-pinned", projectId, ids],
        queryFn: async () => {
            const page = await querySessionsFlatPage({
                projectId: projectId ?? "",
                sessionIds: ids,
                includeArchived: true,
                lowPriority: true,
            })
            if (!page) throw new Error("The pinned sessions did not load")
            return {ids, rows: page.sessions}
        },
        enabled: Boolean(projectId) && ids.length > 0 && get(idleReadyAtom),
        placeholderData: keepWithinProject<PinnedRead>(projectId),
        retry: false,
        staleTime: 30_000,
        refetchInterval: (query) => sessionsPollInterval(query.state.data?.rows),
        refetchOnWindowFocus: true,
    }
})

/** Every agent's latest chats, unfiltered, read once per page load: it orders the agents. */
export const agentChatsQueryAtom = atomWithQuery<SessionStream[]>((get) => {
    const projectId = get(projectIdAtom)
    return {
        queryKey: ["sidebar-agent-activity", projectId],
        queryFn: async ({signal}) => {
            const page = await querySessionsFlatPage({
                projectId: projectId ?? "",
                includeArchived: false,
                excludeOrigins: ["trigger"],
                limit: MAX_SESSION_PAGE,
                order: "descending",
                abortSignal: signal,
                lowPriority: true,
            })
            if (!page) throw new Error("The agent order did not load")
            return page.sessions
        },
        enabled: Boolean(projectId) && get(idleReadyAtom),
        staleTime: Infinity,
        gcTime: Infinity,
        refetchOnWindowFocus: false,
    }
})
