import {useCallback, useMemo, useSyncExternalStore} from "react"

import {sidebarSessionFiltersAtomFamily} from "@agenta/navigation"
import {
    sessionTabScope,
    usePublishRenderedSessionTabs,
    useSessionCardList,
    type UseSessionCardListArgs,
} from "@agenta/sessions/state"
import {arrangeSessionTree, sessionTreeCollapsedAtomFamily} from "@agenta/sessions/tree"
import {SESSION_MENU_TREE_LIST} from "@agenta/sessions-ui"
import {useQueryClient, type Query} from "@tanstack/react-query"
import {useAtomValue} from "jotai"

import {MOBILE_NAV_SCOPE_ID} from "@/features/nav/useMobileNavItems"

/** The rail's "Show sessions created…" switch: the session menu follows it. */
export const useSessionMenuChildSessions = (): boolean =>
    useAtomValue(sidebarSessionFiltersAtomFamily(MOBILE_NAV_SCOPE_ID)).childSessions

/** The session menu's list. The header reads the same list, so both share one set of requests. */
export const sessionMenuListArgs = (
    agentId: string | null,
    childSessions: boolean,
): UseSessionCardListArgs => ({
    policy: {
        origin: childSessions ? "exclude-trigger" : "exclude-trigger-and-calling-session",
        expansions: [],
    },
    agentId: agentId ?? undefined,
    limit: 20,
    withPinned: true,
    withPinnedChildren: childSessions,
})

/** A failed session-list request of this agent that a mounted list reads now. */
const failedListOf = (agentId: string | null) => (query: Query) =>
    query.queryKey[0] === "session-list" &&
    query.queryKey.includes(agentId ?? undefined) &&
    query.getObserversCount() > 0 &&
    query.state.status === "error"

/**
 * The agent's sessions in the session menu's order, so removing the open session (archive,
 * delete) moves to the next one. Also tells the menu whether one of its requests failed, and
 * retries those.
 */
export const useAgentSessionOrder = (agentId: string | null, sessionId: string | null) => {
    const queryClient = useQueryClient()
    // Every loaded row, also those the menu revealed with "Show more": the requests are shared,
    // so a high limit here only lifts the cut, it loads nothing more.
    const childSessions = useSessionMenuChildSessions()
    const list = useSessionCardList({...sessionMenuListArgs(agentId, childSessions), limit: 1000})
    const collapsed = useAtomValue(sessionTreeCollapsedAtomFamily(SESSION_MENU_TREE_LIST))
    // The menu's tree order, without the rows it hides under a collapsed parent.
    const ids = useMemo(
        () =>
            arrangeSessionTree(
                list.groups.flatMap((group) => group.rows.map((vm) => ({vm, group: group.key}))),
                {
                    id: (item) => item.vm.id,
                    parentId: (item) => (childSessions ? item.vm.stream.calling_session?.id : null),
                    groupOf: (item) => item.group,
                    collapsed,
                    focusId: sessionId,
                },
            ).map((row) => row.id),
        [childSessions, collapsed, list.groups, sessionId],
    )
    usePublishRenderedSessionTabs(sessionTabScope(agentId), ids)

    const cache = queryClient.getQueryCache()
    const listFailed = useSyncExternalStore(
        (notify) => cache.subscribe(notify),
        () => cache.findAll({predicate: failedListOf(agentId)}).length > 0,
        () => false,
    )
    // The read below the pins, as this menu observes it: off with child sessions hidden.
    const {treeFailed, retryTree} = list
    const retry = useCallback(() => {
        void queryClient.refetchQueries({predicate: failedListOf(agentId)})
        if (treeFailed) void retryTree()
    }, [queryClient, agentId, treeFailed, retryTree])
    return {failed: listFailed || treeFailed, retry}
}
