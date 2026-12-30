import {createElement, useCallback, useContext, useMemo} from "react"

import type {SessionStream} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import {
    livePollInterval,
    setSidebarSessionFilterDefaults,
    sidebarSessionFiltersAtomFamily,
    sidebarSessionFiltersDirtyAtomFamily,
} from "@agenta/navigation"
import type {
    SidebarScope,
    SidebarSessionFilters,
    SidebarSection,
    SidebarSelection,
    SidebarSlotContext,
} from "@agenta/navigation"
import {
    SessionFilterMenu,
    SidebarBackButton,
    SidebarLayoutContext,
    SidebarToggleButton,
} from "@agenta/navigation-ui"
import {sessionRowVm} from "@agenta/sessions/row"
import {
    pendingBySessionId,
    pinnedSessionIdsAtom,
    useActionableInteractions,
} from "@agenta/sessions/state"
import {
    pinnedSubtreeQueryOptions,
    pinnedSubtreeState,
    readAt,
    splitPinnedSubtree,
} from "@agenta/sessions/tree"
import {useSessionTree} from "@agenta/sessions-ui"
import {keepPreviousData, useQuery, useQueryClient} from "@tanstack/react-query"
import {atom, useAtom, useAtomValue} from "jotai"
import {atomFamily} from "jotai-family"
import {useRouter} from "next/router"

import {agentEntryHref} from "../agents/agentEntry"
import {startBlankSession} from "../chat/useStartBlankSession"
import {useMobileBottomNavItems, useRailSessionRowWrapper} from "../nav/useMobileNavItems"
import {CreditsRemainingWidget} from "../wallet/CreditsRemainingWidget"

import {
    agentSessionsNarrowing,
    agentSessionsPinSplit,
    agentSessionsQuery,
    matchesAgentSessionsNarrowing,
    totalOutsidePins,
} from "./agentSessionsQuery"
import {AgentSidebarHeader} from "./AgentSidebarHeader"
import {
    agentSidebarItems,
    agentSidebarSelectedKey,
    type AgentSidebarSession,
} from "./agentSidebarItems"
import {ConnectedAgentSwitcher} from "./ConnectedAgentSwitcher"
import {openMainSidebar, useSelectedSidebar} from "./selectedSidebar"

const AGENT_SIDEBAR_FILTER_FACETS = ["type", "status", "activity", "childSessions"] as const

/** How many sessions one page of the agent sidebar adds. */
export const AGENT_SIDEBAR_SESSION_LIMIT = 10

/** Past this many pages the list stops growing; "Show N older sessions" opens the rest. */
const AGENT_SIDEBAR_MAX_PAGES = 10

/** Pages asked for under one set of filters; a filter change reads as one page again. */
const agentSidebarPagesAtomFamily = atomFamily((_agentId: string) =>
    atom<{filters: SidebarSessionFilters | null; pages: number}>({filters: null, pages: 1}),
)

/** The filter scope of one agent's sidebar: its own, so it never narrows the main sidebar. */
export const agentSidebarFilterScope = (agentId: string) => `agent-sidebar:${agentId}`

/**
 * The agent's latest sessions and the count of all its sessions, in one request, narrowed by
 * the sidebar's filter menu (Type, Status, Last activity). `loadMore` asks for one more page.
 */
const useAgentSessions = (projectId: string, agentId: string) => {
    const filters = useAtomValue(sidebarSessionFiltersAtomFamily(agentSidebarFilterScope(agentId)))
    const [paging, setPaging] = useAtom(agentSidebarPagesAtomFamily(agentId))
    const pages = paging.filters === filters ? paging.pages : 1
    const interactions = useActionableInteractions(projectId)
    const pending = useMemo(() => pendingBySessionId(interactions.data), [interactions.data])
    // Joined, so a poll that returns the same waiting sessions keeps the same query. Read only
    // under "Waiting" and "Idle": no other filter depends on who is waiting.
    const usesWaiting = filters.status === "waiting" || filters.status === "idle"
    const waitingKey = !usesWaiting ? "" : pending ? [...pending.keys()].sort().join(",") : null
    // Per filter change, not per render: the activity floor reads the clock, and a new floor on
    // every render would make a new query each time.
    const narrowing = useMemo(
        () =>
            agentSessionsNarrowing(
                filters,
                waitingKey === null ? null : waitingKey.split(",").filter(Boolean),
            ),
        [filters, waitingKey],
    )
    const filtered = useAtomValue(
        sidebarSessionFiltersDirtyAtomFamily(agentSidebarFilterScope(agentId)),
    )
    // The waiting list failed to load (the lookup answers null): "Waiting" and "Idle" cannot be
    // answered.
    const waitingFailed = usesWaiting && interactions.data === null
    // Pins have their own group: read by id with no filter, and left out of the list.
    const pinnedIds = useAtomValue(pinnedSessionIdsAtom)
    const split = useMemo(() => agentSessionsPinSplit(narrowing, pinnedIds), [narrowing, pinnedIds])
    const listNarrowing = split.rest
    const query = useQuery({
        // One request for every loaded page, so a poll re-reads the whole list in one call.
        // Until the waiting list loads, a key of its own: never the unfiltered list's.
        ...agentSessionsQuery(
            projectId,
            agentId,
            AGENT_SIDEBAR_SESSION_LIMIT * pages,
            listNarrowing ?? {sessionIds: []},
        ),
        // "Waiting" waits for the waiting list: without it the query would not be narrowed.
        enabled: Boolean(projectId) && listNarrowing !== null,
        // A filter change keeps the rows on screen until the narrowed page arrives.
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
        // The main sidebar's cadence: faster while a session runs or is alive.
        refetchInterval: (query) => livePollInterval(query.state.data?.sessions),
    })
    const pinnedNarrowing = split.pinned
    const pinnedQuery = useQuery({
        ...agentSessionsQuery(
            projectId,
            agentId,
            pinnedNarrowing?.sessionIds?.length ?? 1,
            pinnedNarrowing ?? {sessionIds: []},
        ),
        enabled: Boolean(projectId) && pinnedNarrowing !== null,
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
        refetchInterval: (query) => livePollInterval(query.state.data?.sessions),
    })
    // A failed next page keeps the rows already shown: placeholder data ends at an error, so read
    // the previous page count's cached list.
    const queryClient = useQueryClient()
    const data =
        query.data ??
        (query.isError && pages > 1 && listNarrowing
            ? queryClient.getQueryData<typeof query.data>(
                  agentSessionsQuery(
                      projectId,
                      agentId,
                      AGENT_SIDEBAR_SESSION_LIMIT * (pages - 1),
                      listNarrowing,
                  ).queryKey,
              )
            : undefined)
    const {isPlaceholderData} = query
    const {listRows, pinnedRows, pinnedSet, agentPins} = useMemo(() => {
        const pinnedSet = new Set(pinnedNarrowing?.sessionIds ?? [])
        // A failed waiting list empties the filtered list, not the pins: they ignore the filter.
        const listRows = waitingFailed ? [] : (data?.sessions ?? [])
        // A row pinned a moment ago is still in the list until the pinned read lands: show it
        // pinned from the list's copy, so it moves at once.
        const pinnedRows = new Map<string, SessionStream>()
        for (const row of [...listRows, ...(pinnedQuery.data?.sessions ?? [])])
            if (pinnedSet.has(row.session_id)) pinnedRows.set(row.session_id, row)
        return {listRows, pinnedRows, pinnedSet, agentPins: [...pinnedRows.keys()]}
    }, [data?.sessions, pinnedNarrowing, pinnedQuery.data?.sessions, waitingFailed])
    // Only this agent's pins should spend the subtree request budget.
    const subtreeQuery = useQuery(
        pinnedSubtreeQueryOptions(projectId, agentPins, filters.childSessions),
    )
    const listAt = readAt(query)
    const {subtreeRows, subtreeAt, subtreeFailed} = pinnedSubtreeState(
        subtreeQuery,
        filters.childSessions,
    )
    const {sessions, pinned, underPins, listCount, total} = useMemo(() => {
        const toSession = (row: SessionStream): AgentSidebarSession => {
            const vm = sessionRowVm(row, {
                pinned: pinnedSet.has(row.session_id),
                pending: pending?.get(row.session_id),
            })
            return {
                sessionId: vm.id,
                appId: vm.agentId,
                name: row.name ?? null,
                archived: Boolean(row.archived_at),
                ownerUserId: row.owner_user_id ?? null,
                title: vm.title,
                activityAt: vm.activityAt,
                status: vm.status.status,
                parentId: row.calling_session?.id ?? null,
                running: Boolean(row.flags?.is_running),
            }
        }
        const unpinned = listRows.filter((row) => !pinnedIds.includes(row.session_id))
        // Only this agent's pins grow a tree here.
        const {
            subtree,
            ids: subtreeIds,
            rest: listed,
        } = splitPinnedSubtree({
            listRows: unpinned,
            listAt,
            subtreeRows,
            subtreeAt,
            roots: agentPins,
            pinnedIds: pinnedSet,
            agentId,
        })
        // A row unpinned a moment ago is not in the list until it reloads: keep the pinned
        // read's copy in the list until then, so the row does not blink out. Only when the list's
        // filters would return it: the pinned read ignores them, so under Waiting it can hold a
        // session that is not waiting, which must leave at once rather than when the list lands.
        const listedIds = new Set(listRows.map((row) => row.session_id))
        const held =
            isPlaceholderData && !waitingFailed && listNarrowing
                ? (pinnedQuery.data?.sessions ?? []).filter(
                      (row) =>
                          !pinnedIds.includes(row.session_id) &&
                          !subtreeIds.has(row.session_id) &&
                          !listedIds.has(row.session_id) &&
                          matchesAgentSessionsNarrowing(row, listNarrowing),
                  )
                : []
        const byActivity = (a: AgentSidebarSession, b: AgentSidebarSession) =>
            Date.parse(b.activityAt ?? "") - Date.parse(a.activityAt ?? "") || 0
        return {
            sessions: held.length
                ? [...listed, ...held].map(toSession).sort(byActivity)
                : listed.map(toSession),
            // The rows the server listed, before any moved under a pin: what paging compares.
            listCount: unpinned.length,
            total: totalOutsidePins(
                data?.total ?? null,
                unpinned,
                subtree,
                listNarrowing,
                subtreeAt > listAt,
            ),
            pinned: [...pinnedRows.values()].map(toSession).sort(byActivity),
            underPins: subtree.map(toSession),
        }
    }, [
        agentId,
        subtreeRows,
        listAt,
        subtreeAt,
        pending,
        listRows,
        pinnedRows,
        pinnedSet,
        agentPins,
        data?.total,
        pinnedQuery.data?.sessions,
        isPlaceholderData,
        pinnedIds,
        waitingFailed,
        listNarrowing,
    ])
    const status = waitingFailed
        ? "error"
        : query.isPending
          ? "loading"
          : query.isError
            ? "error"
            : "ready"
    const {refetch} = query
    const {refetch: refetchPinned, isError: pinnedReadFailed} = pinnedQuery
    const {refetch: refetchSubtree} = subtreeQuery
    const {refetch: refetchInteractions} = interactions
    const retry = useCallback(
        () => void (waitingFailed ? refetchInteractions() : refetch()),
        [refetch, refetchInteractions, waitingFailed],
    )
    // Shown in the Pinned group, so a failed pin read does not stop the list from paging.
    const pinnedFailed =
        pinnedNarrowing !== null && ((pinnedReadFailed && pinned.length === 0) || subtreeFailed)
    const retryPinned = useCallback(() => {
        if (pinnedReadFailed) void refetchPinned()
        if (subtreeFailed) void refetchSubtree()
    }, [pinnedReadFailed, refetchPinned, refetchSubtree, subtreeFailed])
    const serverTotal = data?.total ?? null
    const canLoadMore =
        status === "ready" &&
        pages < AGENT_SIDEBAR_MAX_PAGES &&
        serverTotal !== null &&
        serverTotal > listCount
    // Placeholder rows mean the last page asked for has not landed yet.
    const loadMore = useCallback(() => {
        if (isPlaceholderData) return
        setPaging({filters, pages: pages + 1})
    }, [filters, isPlaceholderData, pages, setPaging])
    // A pinned session's id is not in the list: until the pins load, the list cannot say it is new.
    const pinsLoading = pinnedNarrowing !== null && pinnedQuery.isPending
    return {
        sessions,
        pinned,
        underPins,
        pinsLoading,
        pinnedFailed,
        retryPinned,
        total,
        loadMore: canLoadMore ? loadMore : undefined,
        status,
        retry,
        filtered,
        tree: filters.childSessions,
    } as const
}

const sessionKey = (session: AgentSidebarSession) => session.sessionId
const parentKey = (session: AgentSidebarSession) => session.parentId
const isRunning = (session: AgentSidebarSession) => session.running
const sessionTitle = (session: AgentSidebarSession) => session.title

/** One agent's own sidebar. `railScope` loads this module only while an agent sidebar shows. */
export const createAgentSidebarScope = (
    workspaceId: string,
    projectId: string,
    agentId: string,
): SidebarScope => {
    const projectURL = `/w/${workspaceId}/p/${projectId}`
    // Unfiltered by default: the list shows the agent's latest sessions of every kind and age.
    // Reset returns here.
    setSidebarSessionFilterDefaults(agentSidebarFilterScope(agentId), {
        type: "all",
        activity: "all",
        status: "all",
    })

    const useSelection = (): SidebarSelection => {
        const router = useRouter()
        // A filtered or loading list cannot say a session is new.
        const {sessions, pinned, underPins, pinsLoading, pinnedFailed, status, filtered} =
            useAgentSessions(projectId, agentId)
        const listed = useMemo(
            () =>
                status === "ready" && !filtered && !pinsLoading && !pinnedFailed
                    ? new Set([...pinned, ...underPins, ...sessions].map((row) => row.sessionId))
                    : null,
            [filtered, pinned, underPins, pinsLoading, pinnedFailed, sessions, status],
        )
        const selectedKeyOverride = agentSidebarSelectedKey(router.query, agentId, listed)
        return useMemo(
            () => (selectedKeyOverride ? {mode: "route", selectedKeyOverride} : {mode: "route"}),
            [selectedKeyOverride],
        )
    }

    // The phone sheet ends after the session list: no Templates, Settings, workspace switcher,
    // credits or row menus there.
    const useSections = (): SidebarSection[] => {
        const t = useT(agentSidebarCatalog)
        const phone = useContext(SidebarLayoutContext) === "phone"
        const bottomItems = useMobileBottomNavItems(projectURL)
        const wrapSessionRow = useRailSessionRowWrapper(projectURL)
        const {
            sessions,
            pinned,
            underPins,
            pinnedFailed,
            pinsLoading,
            retryPinned,
            total,
            loadMore,
            status,
            retry,
            filtered,
            tree: treeOn,
        } = useAgentSessions(projectId, agentId)
        const router = useRouter()
        const openSessionId =
            typeof router.query.session_id === "string" ? router.query.session_id : null
        // The pins lead, in a group of their own, with the sessions below them.
        const pinnedGroupKeys = useMemo(
            () => new Set([...pinned, ...underPins].map(sessionKey)),
            [pinned, underPins],
        )
        const treeItems = useMemo(
            () => [...pinned, ...underPins, ...sessions],
            [pinned, underPins, sessions],
        )
        const groupOf = useCallback(
            (session: AgentSidebarSession) =>
                pinnedGroupKeys.has(session.sessionId) ? "pinned" : "",
            [pinnedGroupKeys],
        )
        const tree = useSessionTree({
            items: treeItems,
            groupOf,
            id: sessionKey,
            parentId: parentKey,
            running: isRunning,
            title: sessionTitle,
            list: `agent-sidebar:${agentId}`,
            enabled: treeOn,
            focusId: openSessionId,
        })
        // The main sidebar's filter, without Group by and Agent: the agent is this one. No search
        // button: the command palette covers it.
        const sessionsActions = useMemo(
            () =>
                createElement(SessionFilterMenu, {
                    scopeId: agentSidebarFilterScope(agentId),
                    facets: AGENT_SIDEBAR_FILTER_FACETS,
                }),
            [],
        )

        return useMemo(() => {
            const {pages, sessions: sessionsRow} = agentSidebarItems({
                projectURL,
                agentId,
                newSessionHref: agentEntryHref(projectURL, agentId),
                onNewSession: () => startBlankSession(projectURL, agentId),
                sessions,
                pinned,
                pinnedFailed,
                pinsLoading,
                onRetryPinned: retryPinned,
                total,
                onLoadMore: loadMore,
                status,
                onRetry: retry,
                t,
                phone,
                wrapSessionRow: phone ? undefined : wrapSessionRow,
                sessionsActions,
                filtered,
                tree: treeOn ? tree : undefined,
                pinnedGroupKeys,
            })
            const top: SidebarSection[] = [
                {key: "agent", items: pages},
                {key: "sessions", items: [sessionsRow], dividerBefore: true},
            ]
            return phone
                ? top
                : [
                      ...top,
                      {key: "bottom", items: bottomItems, placement: "bottom", mode: "vertical"},
                  ]
        }, [
            bottomItems,
            pinnedGroupKeys,
            filtered,
            loadMore,
            phone,
            pinned,
            pinnedFailed,
            pinsLoading,
            retry,
            retryPinned,
            sessions,
            sessionsActions,
            status,
            t,
            total,
            tree,
            treeOn,
            wrapSessionRow,
        ])
    }

    const Header = ({collapsed, onDismiss}: SidebarSlotContext) => {
        const router = useRouter()
        const selected = useSelectedSidebar()
        return (
            <AgentSidebarHeader
                collapsed={collapsed}
                back={
                    <SidebarBackButton
                        collapsed={collapsed}
                        onBack={() => {
                            const fromAgents =
                                selected.kind === "agent" && selected.from === "agents"
                            openMainSidebar()
                            if (fromAgents) void router.push(`${projectURL}/agents`)
                        }}
                    />
                }
                toggle={<SidebarToggleButton onDismiss={onDismiss} />}
                switcher={
                    <ConnectedAgentSwitcher
                        projectURL={projectURL}
                        projectId={projectId}
                        current={{kind: "agent", agentId}}
                        collapsed={collapsed}
                    />
                }
            />
        )
    }

    const Footer = ({collapsed}: SidebarSlotContext) =>
        useContext(SidebarLayoutContext) === "phone" ? null : (
            <CreditsRemainingWidget
                projectId={projectId}
                settingsURL={`${projectURL}/settings`}
                collapsed={collapsed}
            />
        )

    return {
        id: `agent-sidebar:${agentId}`,
        useSelection,
        useSections,
        header: Header,
        footer: Footer,
    }
}
