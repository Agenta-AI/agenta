import {livenessPollInterval, querySessions, type SessionStream} from "@agenta/entities/session"

import {sessionOpenTarget} from "../row/sessionOpenTarget"

/** The longest `calling_session.ids` list the sessions query accepts; above it the server answers 422. */
const MAX_CALLING_SESSION_IDS = 500

/** Levels read below the pins: deeper than any list indents, and a stop for data that loops. */
const MAX_PINNED_SUBTREE_LEVELS = 8

/** The pins' idle cadence in the rail, so the rows under a pin stay as live as the pin. */
const PINNED_SUBTREE_IDLE_POLL_MS = 60_000

const activity = (row: SessionStream) => new Date(row.updated_at ?? row.created_at ?? 0).getTime()

/**
 * Every session below `pinnedIds`: their children, those children's children, and so on, one
 * request per level (and per 500 parents). No other predicate: a pin's tree ignores the list's
 * filters as the pin does. Archived sessions are left out, as every list leaves them out. Newest
 * activity first.
 */
const queryPinnedSubtree = async (
    projectId: string,
    pinnedIds: readonly string[],
): Promise<SessionStream[]> => {
    // A pin below a pin is returned too but not walked twice. It stays in the answer as a link:
    // unpin it and the rows under it still reach the pin above while the read re-keys.
    const walked = new Set(pinnedIds)
    const returned = new Set<string>()
    const rows: SessionStream[] = []
    let parents = [...pinnedIds]
    for (let level = 0; level < MAX_PINNED_SUBTREE_LEVELS && parents.length > 0; level++) {
        const chunks: string[][] = []
        for (let start = 0; start < parents.length; start += MAX_CALLING_SESSION_IDS)
            chunks.push(parents.slice(start, start + MAX_CALLING_SESSION_IDS))
        const pages = await Promise.all(
            chunks.map((ids) =>
                querySessions({
                    projectId,
                    callingSessionIds: ids,
                    includeArchived: false,
                    lowPriority: true,
                }),
            ),
        )
        parents = []
        for (const page of pages) {
            // A failed level must not read as "no children": it would drop the tree until the
            // next poll. Throwing keeps the last good answer.
            if (!page) throw new Error("The sessions under the pins did not load")
            for (const row of page) {
                if (!returned.has(row.session_id)) {
                    returned.add(row.session_id)
                    rows.push(row)
                }
                if (walked.has(row.session_id)) continue
                walked.add(row.session_id)
                parents.push(row.session_id)
            }
        }
    }
    return rows.sort((a, b) => activity(b) - activity(a))
}

/**
 * The read of every session below the pins, for a list that shows child sessions under a pinned
 * session. One cache entry per pin set, shared by every list that shows pins. Keyed under the
 * pinned read's prefix, so whatever refreshes or renames the pins refreshes these rows too, and
 * polled on the same cadence.
 */
export const pinnedSubtreeQueryOptions = (
    projectId: string,
    pinnedIds: readonly string[],
    enabled: boolean,
) => {
    // Sorted and capped as the pinned read caps them, so the key is stable and the read valid.
    const roots = [...pinnedIds].sort().slice(0, MAX_CALLING_SESSION_IDS)
    return {
        queryKey: ["sidebar-sessions-pinned", projectId, "subtree", roots] as const,
        queryFn: () => queryPinnedSubtree(projectId, roots),
        enabled: enabled && Boolean(projectId) && roots.length > 0,
        staleTime: 30_000,
        refetchInterval: (query: {state: {data?: SessionStream[] | null}}) =>
            livenessPollInterval(query.state.data, {idle: PINNED_SUBTREE_IDLE_POLL_MS}),
        refetchOnWindowFocus: true,
    }
}

/**
 * The rows of `rows` that sit below a session of `pinnedIds`, through parents in `rows`. Read
 * against the CURRENT pins: the query can hand back rows of a pin set that has changed since (a
 * placeholder, a read in flight), and a row whose pin is gone must go back to its own place at
 * once. A pinned row is not in the result: it shows as a pin. With `agentId`, only that agent's
 * sessions, and only through that agent's sessions.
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
