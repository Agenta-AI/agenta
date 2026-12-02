import {createElement, useCallback, useContext, useMemo} from "react"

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
import {useSessionTree} from "@agenta/sessions-ui"
import {pendingBySessionId, useActionableInteractions} from "@agenta/sessions/state"
import {keepPreviousData, useQuery} from "@tanstack/react-query"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {agentEntryHref} from "../agents/agentEntry"
import {startBlankSession} from "../chat/useStartBlankSession"
import {useMobileBottomNavItems, useRailSessionRowWrapper} from "../nav/useMobileNavItems"
import {CreditsRemainingWidget} from "../wallet/CreditsRemainingWidget"

import {agentSessionsNarrowing, agentSessionsQuery} from "./agentSessionsQuery"
import {AgentSidebarHeader} from "./AgentSidebarHeader"
import {
    agentSidebarItems,
    agentSidebarSelectedKey,
    type AgentSidebarSession,
} from "./agentSidebarItems"
import {ConnectedAgentSwitcher} from "./ConnectedAgentSwitcher"
import {openMainSidebar, useSelectedSidebar} from "./selectedSidebar"

const AGENT_SIDEBAR_FILTER_FACETS = ["type", "status", "activity", "childSessions"] as const

/** How many latest sessions the agent sidebar lists; "Show N older sessions" opens the rest. */
export const AGENT_SIDEBAR_SESSION_LIMIT = 10

/** The filter scope of one agent's sidebar: its own, so it never narrows the main sidebar. */
export const agentSidebarFilterScope = (agentId: string) => `agent-sidebar:${agentId}`

/**
 * The agent's latest sessions and the count of all its sessions, in one request, narrowed by
 * the sidebar's filter menu (Type, Status, Last activity).
 */
const useAgentSessions = (projectId: string, agentId: string) => {
    const filters = useAtomValue(sidebarSessionFiltersAtomFamily(agentSidebarFilterScope(agentId)))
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
    const query = useQuery({
        // Until the waiting list loads, a key of its own: never the unfiltered list's.
        ...agentSessionsQuery(
            projectId,
            agentId,
            AGENT_SIDEBAR_SESSION_LIMIT,
            narrowing ?? {sessionIds: []},
        ),
        // "Waiting" waits for the waiting list: without it the query would not be narrowed.
        enabled: Boolean(projectId) && narrowing !== null,
        // A filter change keeps the rows on screen until the narrowed page arrives.
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
        // The main sidebar's cadence: faster while a session runs or is alive.
        refetchInterval: (query) => livePollInterval(query.state.data?.sessions),
    })
    const sessions = useMemo(
        () =>
            (waitingFailed ? [] : (query.data?.sessions ?? [])).map((row): AgentSidebarSession => {
                const vm = sessionRowVm(row, {
                    pinned: false,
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
            }),
        [pending, query.data?.sessions, waitingFailed],
    )
    const status = waitingFailed
        ? "error"
        : query.isPending
          ? "loading"
          : query.isError
            ? "error"
            : "ready"
    const {refetch} = query
    const {refetch: refetchInteractions} = interactions
    const retry = useCallback(
        () => void (waitingFailed ? refetchInteractions() : refetch()),
        [refetch, refetchInteractions, waitingFailed],
    )
    return {
        sessions,
        total: query.data?.total ?? null,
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
        const {sessions, status, filtered} = useAgentSessions(projectId, agentId)
        const listed = useMemo(
            () =>
                status === "ready" && !filtered
                    ? new Set(sessions.map((row) => row.sessionId))
                    : null,
            [filtered, sessions, status],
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
            total,
            status,
            retry,
            filtered,
            tree: treeOn,
        } = useAgentSessions(projectId, agentId)
        const router = useRouter()
        const openSessionId =
            typeof router.query.session_id === "string" ? router.query.session_id : null
        const tree = useSessionTree({
            items: sessions,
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
                total,
                status,
                onRetry: retry,
                t,
                phone,
                wrapSessionRow: phone ? undefined : wrapSessionRow,
                sessionsActions,
                filtered,
                tree: treeOn ? tree : undefined,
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
            filtered,
            phone,
            retry,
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
