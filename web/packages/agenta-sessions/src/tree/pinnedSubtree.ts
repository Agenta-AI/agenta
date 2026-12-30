import {
    livenessPollInterval,
    MAX_SESSION_IDS_PER_QUERY,
    querySessionsFlatPage,
    SESSION_IDLE_POLL_MS,
    type SessionStream,
} from "@agenta/entities/session"
import {keepPreviousData} from "@tanstack/react-query"

import {sessionOpenTarget} from "../row/sessionOpenTarget"

/** Not under the pinned read's prefix: a stream badge invalidates that on every turn, and each
 * would rerun the whole walk. Renames patch it by name (`NAMED_SESSION_QUERY_KEYS`). */
export const PINNED_SUBTREE_QUERY_KEY = "pinned-session-subtree"

/** What one refresh may spend below the pins, so a poll stays cheap: 500 rows read (validated or
 * not) and 20 requests, cursor pages included. A bigger tree shows its first rows, level by level,
 * newest first. Under these caps a level never names more than the 500 parents one request takes. */
const PINNED_SUBTREE_ROW_BUDGET = 500
const PINNED_SUBTREE_REQUEST_BUDGET = 20
const PINNED_SUBTREE_PAGE_SIZE = 100

type SubtreeRow = SessionStream & {pageReadAt?: number}

const activity = (row: SessionStream) => new Date(row.updated_at ?? row.created_at ?? 0).getTime()

/**
 * Every unarchived session below `pinnedIds`, with no other predicate, level by level until no new
 * parent comes back, one request at a time, within the budgets. A pin below a pin is returned (it
 * links its rows to the pin above once unpinned) but asked about once, which also ends a cycle.
 * Stops when the read is cancelled. Newest first.
 */
const queryPinnedSubtree = async (
    projectId: string,
    pinnedIds: readonly string[],
    signal?: AbortSignal,
): Promise<SessionStream[]> => {
    const walked = new Set(pinnedIds)
    const rows: SubtreeRow[] = []
    let parents = [...pinnedIds]
    let next: string[] = []
    let cursor: {newest?: string; next?: string} = {}
    let read = 0
    for (let requests = 0; requests < PINNED_SUBTREE_REQUEST_BUDGET; requests++) {
        const limit = Math.min(PINNED_SUBTREE_PAGE_SIZE, PINNED_SUBTREE_ROW_BUDGET - read)
        if (parents.length === 0 || limit <= 0) break
        signal?.throwIfAborted()
        const page = await querySessionsFlatPage({
            projectId,
            callingSessionIds: parents,
            includeArchived: false,
            lowPriority: true,
            limit,
            order: "descending",
            abortSignal: signal,
            ...cursor,
        })
        // Throw, so a failed page keeps the last answer rather than reading as no children.
        if (!page) throw new Error("The sessions under the pins did not load")
        // `count` is what the server returned; `sessions` is what survived validation.
        read += page.count
        const pageReadAt = Date.now()
        for (const row of page.sessions) {
            rows.push({...row, pageReadAt})
            if (walked.has(row.session_id)) continue
            walked.add(row.session_id)
            next.push(row.session_id)
        }
        if (page.count >= limit && page.windowing?.next) {
            cursor = {newest: page.windowing.newest ?? undefined, next: page.windowing.next}
        } else {
            ;[parents, next, cursor] = [next, [], {}]
        }
    }
    return rows.sort((a, b) => activity(b) - activity(a))
}

/** The read below the pins, one cache entry per pin set shared by every list. A pin change keeps
 * the previous rows on screen while the new set is read. */
export const pinnedSubtreeQueryOptions = (
    projectId: string,
    pinnedIds: readonly string[],
    enabled: boolean,
) => {
    // Sorted and capped as the pinned read caps them, so the key is stable and the read valid.
    const roots = [...pinnedIds].sort().slice(0, MAX_SESSION_IDS_PER_QUERY)
    return {
        queryKey: [PINNED_SUBTREE_QUERY_KEY, projectId, roots] as const,
        queryFn: ({signal}: {signal?: AbortSignal} = {}) =>
            queryPinnedSubtree(projectId, roots, signal),
        enabled: enabled && Boolean(projectId) && roots.length > 0,
        staleTime: 30_000,
        refetchInterval: (query: {state: {data?: SessionStream[] | null}}) =>
            livenessPollInterval(query.state.data, {idle: SESSION_IDLE_POLL_MS}),
        refetchOnWindowFocus: true,
        placeholderData: keepPreviousData,
    }
}

/** When a read's rows were fetched; 0 for placeholder data, so any landed read is fresher. */
export const readAt = (read: {isPlaceholderData: boolean; dataUpdatedAt: number}) =>
    read.isPlaceholderData ? 0 : read.dataUpdatedAt

const EMPTY_ROWS: readonly SessionStream[] = []

/** Disabled queries retain cached rows. A failed refresh can still show the last good tree. */
export const pinnedSubtreeState = (
    query: Parameters<typeof readAt>[0] & {data?: SessionStream[]; isError: boolean},
    enabled: boolean,
) => ({
    subtreeRows: enabled && query.data ? query.data : EMPTY_ROWS,
    subtreeAt: enabled ? readAt(query) : 0,
    subtreeFailed: enabled && query.isError && query.data === undefined,
})

/**
 * Pass only pins loaded by this list as `roots`. Stored IDs can outlive deleted sessions.
 * Check them against `pinnedIds` so unpinning takes effect before the next fetch.
 * Each descendant appears once in `subtree`, using the list copy if it is newer.
 * `rest` contains the remaining list rows.
 */
export const splitPinnedSubtree = ({
    listRows,
    listAt,
    subtreeRows,
    subtreeAt,
    roots,
    pinnedIds,
    agentId,
}: {
    listRows: readonly SessionStream[]
    listAt: number
    subtreeRows: readonly SessionStream[]
    subtreeAt: number
    roots: Iterable<string>
    pinnedIds: ReadonlySet<string>
    agentId?: string
}) => {
    const current = new Set([...roots].filter((id) => pinnedIds.has(id)))
    const under = pinnedSubtreeRows(subtreeRows, current, agentId)
    const ids = new Set(under.map((row) => row.session_id))
    const listCopy = new Map(listRows.map((row) => [row.session_id, row]))
    return {
        subtree: under.map((row: SubtreeRow) => {
            // A list poll can land between pages. Placeholder rows always lose to a landed read.
            const rowAt = subtreeAt === 0 ? 0 : (row.pageReadAt ?? subtreeAt)
            return listAt > rowAt ? (listCopy.get(row.session_id) ?? row) : row
        }),
        ids,
        rest: listRows.filter((row) => !ids.has(row.session_id)),
    }
}

/**
 * The rows of `rows` below a session of `pinnedIds`, through parents in `rows`; not the pinned rows
 * themselves. With `agentId`, only that agent's sessions, and only through that agent's sessions.
 */
export const pinnedSubtreeRows = (
    rows: readonly SessionStream[],
    pinnedIds: ReadonlySet<string>,
    agentId?: string,
): SessionStream[] => {
    if (pinnedIds.size === 0) return []
    const candidates = agentId
        ? rows.filter((row) => sessionOpenTarget(row)?.appId === agentId)
        : rows
    const parentOf = new Map(
        candidates.map((row) => [row.session_id, row.calling_session?.id ?? null]),
    )
    const under = new Map<string, boolean>()
    const isUnder = (id: string): boolean => {
        const known = under.get(id)
        if (known !== undefined) return known
        // Marked first, so a cycle in bad data ends here instead of looping.
        under.set(id, false)
        const parent = parentOf.get(id)
        const result = Boolean(parent) && (pinnedIds.has(parent!) || isUnder(parent!))
        under.set(id, result)
        return result
    }
    return candidates.filter((row) => !pinnedIds.has(row.session_id) && isUnder(row.session_id))
}
