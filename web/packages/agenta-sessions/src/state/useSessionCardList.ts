import {useCallback, useEffect, useMemo, useState} from "react"

import {type SessionExpansion, type SessionStream} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import sessionsStatusCatalog from "@agenta/i18n/catalogs/sessions.status"
import {projectIdAtom} from "@agenta/shared/state"
import {useQuery} from "@tanstack/react-query"
import {useAtomValue} from "jotai"

import {sessionRowVm, type SessionRowVm} from "../row/viewModel"
import {
    pinnedSubtreeQueryOptions,
    pinnedSubtreeRows,
    readAt,
    splitPinnedSubtree,
} from "../tree/pinnedSubtree"

import {pinnedSessionIdsAtom} from "./pins"
import {
    awaitingHiddenRows,
    sessionGroupRows,
    shouldLoadMoreForHiddenRows,
    type SessionListRequestPolicy,
} from "./sessionListPolicy"
import {
    pendingBySessionId,
    rowsFromPages,
    useActionableInteractions,
    useSessionList,
    type SessionListOptions,
} from "./useSessionList"

/**
 * A pin is an explicit user request and overrides the surface's origin filter — a pinned
 * automation session must still show on a human-mode (exclude-trigger) card (P2-8). It also
 * needs the `trigger` expansion regardless of the card's own policy: a human-mode card never
 * requests it, so a pinned automation row's name would otherwise never resolve and fall back to
 * "Missing schedule".
 */
export function pinnedSessionListArgs(
    policy: SessionListRequestPolicy,
    agentId: string | undefined,
    pinnedIds: string[],
    enabled: boolean,
    lowPriority = false,
): SessionListOptions {
    return {
        originPolicy: "all",
        expansions: Array.from(new Set<SessionExpansion>([...policy.expansions, "trigger"])),
        agentId,
        sessionIds: pinnedIds,
        enabled,
        lowPriority,
    }
}

export interface SessionCardGroup {
    key: "waiting" | "pinned" | "recent"
    /** Absent when the heading is noise — a lone "Recent" over a plain list is one. */
    label?: string
    rows: SessionRowVm[]
}

export interface UseSessionCardListArgs {
    policy: SessionListRequestPolicy
    /** Scope to one agent's sessions — the app overview. Omit for the whole project. */
    agentId?: string
    /** Caps the CARD, not each group — pinning a visible row is a pure reorder, never growth. */
    limit?: number
    /** Pinned sessions lead the list, and are excluded from the recent rows below them. */
    withPinned?: boolean
    /** With `withPinned`: the sessions below a pin follow it into the pinned group, past the
     * card's filters, as the pin does. For a list that shows child sessions under their parent. */
    withPinnedChildren?: boolean
    /** The card sits beside the screen's content (the chat pane, the tab rail), not as it. */
    lowPriority?: boolean
}

/**
 * A capped session list for a card surface (Home, an agent's overview). Groups run
 * waiting → pinned → recent: waiting leads because a blocked session is the only row that costs
 * you something to miss; the rest is history you can browse at your own pace.
 *
 * The gate poll is project-wide, so its ids alone can't be trusted as this card's waiting set —
 * they go back to the server as a `session_ids` pushdown, which intersects them with the card's
 * own scope (agent, origin, archived). Membership and order stay the server's; which GROUP a
 * loaded row renders in is decided here, so pinning moves it without waiting on two refetches.
 * A waiting session that is also pinned renders once, in the group you must act on.
 *
 * "Show more" reveals in place, a page at a time — wanting three more rows is not the "View all"
 * errand, and the list's own query already holds the next page.
 */
export const useSessionCardList = ({
    policy,
    agentId,
    limit = 7,
    withPinned = false,
    withPinnedChildren = false,
    lowPriority = false,
}: UseSessionCardListArgs) => {
    const t = useT(sessionsStatusCatalog)
    const [extraRows, setExtraRows] = useState(0)
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const pinnedIds = useAtomValue(pinnedSessionIdsAtom)

    const interactions = useActionableInteractions(projectId)
    const pendingBySession = useMemo(
        () => pendingBySessionId(interactions.data),
        [interactions.data],
    )
    const waitingIds = useMemo(
        () => (pendingBySession ? [...pendingBySession.keys()] : []),
        [pendingBySession],
    )
    const useWaiting = waitingIds.length > 0

    const waitingQuery = useSessionList({
        originPolicy: policy.origin,
        expansions: policy.expansions,
        agentId,
        sessionIds: waitingIds,
        enabled: useWaiting,
        lowPriority,
    })
    const usePins = withPinned && pinnedIds.length > 0
    const pinnedQuery = useSessionList(
        pinnedSessionListArgs(policy, agentId, pinnedIds, usePins, lowPriority),
    )
    const listQuery = useSessionList({
        originPolicy: policy.origin,
        expansions: policy.expansions,
        agentId,
        excludeSessionIds: withPinned ? [...pinnedIds, ...waitingIds] : waitingIds,
        lowPriority,
    })

    const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds])
    const useSubtree = usePins && withPinnedChildren
    const subtreeQuery = useQuery(pinnedSubtreeQueryOptions(projectId, pinnedIds, useSubtree))
    // Memoized: `rowsFromPages` mints a new array per call, and an unstable array here would
    // re-derive every row VM (and re-render every memoized row) on every render.
    // Which rules each group applies (pins and waiting rows are exempt from all of them, both
    // being rows someone asked for by name) is `sessionGroupRows`.
    const listRows = useMemo(
        () => sessionGroupRows("main", rowsFromPages(listQuery.data?.pages)),
        [listQuery.data?.pages],
    )
    const waitingRowsAll = useMemo(
        () =>
            useWaiting ? sessionGroupRows("waiting", rowsFromPages(waitingQuery.data?.pages)) : [],
        [useWaiting, waitingQuery.data?.pages],
    )
    const waitingSet = useMemo(
        () => new Set(waitingRowsAll.map((row) => row.session_id)),
        [waitingRowsAll],
    )
    const pinnedRowsAll = useMemo(
        () => (usePins ? sessionGroupRows("pinned", rowsFromPages(pinnedQuery.data?.pages)) : []),
        [usePins, pinnedQuery.data?.pages],
    )
    const listAt = readAt(listQuery)
    const subtreeAt = readAt(subtreeQuery)
    // With an agent, only that agent's pins (the ones this list loaded) grow a tree here: a child
    // of another agent's pin keeps its place in the list.
    const trees = useMemo(
        () =>
            splitPinnedSubtree({
                listRows,
                listAt,
                subtreeRows: useSubtree ? (subtreeQuery.data ?? []) : [],
                subtreeAt,
                roots: agentId ? pinnedRowsAll.map((row) => row.session_id) : pinnedIds,
                pinnedIds: pinnedSet,
                agentId,
            }),
        [
            listRows,
            listAt,
            useSubtree,
            subtreeQuery.data,
            subtreeAt,
            agentId,
            pinnedRowsAll,
            pinnedIds,
            pinnedSet,
        ],
    )
    const knownById = useMemo(() => {
        const byId = new Map<string, SessionStream>()
        for (const row of [...pinnedRowsAll, ...listRows]) byId.set(row.session_id, row)
        return byId
    }, [pinnedRowsAll, listRows])

    const shownLimit = limit + extraRows
    const {groups, isEmpty, shownCount, hidden} = useMemo(() => {
        const waitingRows = waitingRowsAll.slice(0, shownLimit)
        const allPins = usePins
            ? pinnedIds.flatMap((id) => {
                  const row = knownById.get(id)
                  return row && !waitingSet.has(id) ? [row] : []
              })
            : []
        const pinsShown = allPins.slice(0, Math.max(0, shownLimit - waitingRows.length))
        // The rows under a shown pin show with it, in its group (Waiting for a waiting pin), and
        // never count toward the limit, so the cut cannot part a child from its parent. A waiting
        // row below a pin is in Waiting, and its own rows follow it there.
        const settled = trees.subtree.filter((row) => !waitingSet.has(row.session_id))
        const under = (shown: readonly SessionStream[]) =>
            pinnedSubtreeRows(settled, new Set(shown.map((row) => row.session_id)))
        const waitingGroup = [...waitingRows, ...under(waitingRows)]
        const pinnedRows = [...pinsShown, ...under(pinsShown)]
        const recentAll = trees.rest
            // Only a card that RENDERS a pinned group may withhold pinned rows from here. Automation
            // runs doesn't, so filtering them out unconditionally made pinning one delete it from view.
            .filter(
                (row) =>
                    (!withPinned || !pinnedSet.has(row.session_id)) &&
                    !waitingSet.has(row.session_id),
            )
        const recentRows = recentAll.slice(
            0,
            Math.max(0, shownLimit - waitingRows.length - pinsShown.length),
        )

        const grouped = waitingGroup.length > 0 || pinnedRows.length > 0
        const vm = (row: SessionStream) =>
            sessionRowVm(row, {
                pinned: pinnedSet.has(row.session_id),
                pending: pendingBySession?.get(row.session_id),
            })
        const result: SessionCardGroup[] = []
        if (waitingGroup.length > 0)
            result.push({
                key: "waiting",
                label: t("sessions.status.waitingForInput"),
                rows: waitingGroup.map(vm),
            })
        if (pinnedRows.length > 0)
            result.push({
                key: "pinned",
                label: t("sessions.status.pinned"),
                rows: pinnedRows.map(vm),
            })
        result.push({
            key: "recent",
            label: grouped && recentRows.length > 0 ? t("sessions.status.recent") : undefined,
            rows: recentRows.map(vm),
        })
        return {
            groups: result,
            isEmpty:
                recentRows.length === 0 && pinnedRows.length === 0 && waitingGroup.length === 0,
            shownCount: recentRows.length + pinnedRows.length + waitingGroup.length,
            // Rows loaded but cut, in any group: what "Show more" reveals.
            hidden:
                waitingRowsAll.length -
                waitingRows.length +
                allPins.length -
                pinsShown.length +
                recentAll.length -
                recentRows.length,
        }
    }, [
        waitingRowsAll,
        shownLimit,
        usePins,
        pinnedIds,
        knownById,
        trees,
        waitingSet,
        withPinned,
        pinnedSet,
        pendingBySession,
        t,
    ])

    const canShowMore = !isEmpty && (hidden > 0 || Boolean(listQuery.hasNextPage))
    const {hasNextPage, isFetchingNextPage, fetchNextPage} = listQuery
    const showMore = useCallback(() => {
        setExtraRows((shown) => shown + limit)
        if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
    }, [limit, hasNextPage, isFetchingNextPage, fetchNextPage])

    // A whole page can be unstarted rows (they are the newest) — pull the next one rather than
    // showing the card's empty state over sessions that exist one page down.
    const topUpArgs = {
        visibleRows: shownCount,
        hasNextPage: Boolean(hasNextPage),
        isError: listQuery.isFetchNextPageError,
    }
    // Held across the in-flight request too, or the card would flash empty mid-top-up.
    const awaitingTopUp = awaitingHiddenRows(topUpArgs)
    const shouldTopUp = shouldLoadMoreForHiddenRows({...topUpArgs, isFetchingNextPage})
    useEffect(() => {
        if (shouldTopUp) void fetchNextPage()
    }, [shouldTopUp, fetchNextPage])

    return {
        groups,
        isPending: listQuery.isPending || awaitingTopUp,
        isEmpty: isEmpty && !awaitingTopUp,
        /** All gated rows in this card's scope — the header's "N waiting" badge. */
        waitingTotal: waitingRowsAll.length,
        canShowMore,
        showMore,
        /** The read below the pins failed with nothing to show for it; read only while it is on. */
        treeFailed: useSubtree && subtreeQuery.isError && subtreeQuery.data === undefined,
        retryTree: subtreeQuery.refetch,
    }
}
