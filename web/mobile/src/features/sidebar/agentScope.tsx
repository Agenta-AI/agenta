import {useMemo, type MouseEvent} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    activeSessionFiltersAtomFamily,
    agentSessionsScope,
    retrySessionsAtomFamily,
    sessionListAtomFamily,
    sessionListOffAtom,
    type SidebarPage,
    type SidebarScope,
    type SidebarSection,
    type SidebarSelection,
    type SidebarView,
} from "@agenta/navigation/sidebar"
import {FilterMenu, type SwitchState} from "@agenta/navigation-ui/sidebar"
import {
    BroadcastIcon,
    ChartLineIcon,
    ChatsIcon,
    ClockClockwiseIcon,
    PlusIcon,
    SlidersHorizontalIcon,
} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"
import {useRouter} from "next/router"

import {agentPageHref, isAgentPageView, type AgentPageView} from "../agent-sidebar/agentPages"
import {openMainSidebar, useSelectedSidebar} from "../agent-sidebar/selectedSidebar"
import {agentEntryHref} from "../agents/agentEntry"
import {startBlankSession} from "../chat/useStartBlankSession"

import {AgentSwitcher} from "./AgentSwitcher"
import {AgentTile} from "./AgentTile"
import {InnerHeader} from "./InnerHeader"
import {PAGE} from "./pageKeys"
import {sidebarPlace} from "./place"
import {sessionRowKey} from "./sessionKeys"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import {SidebarFooter} from "./SidebarFooter"
import {useAgentNames} from "./useSessionHeadingText"
import {useSessionSection} from "./useSessionSection"
import {useSyncLocalSessions} from "./useSyncLocalSessions"

const SHORT_PAGES = 3

const PAGE_OF_VIEW: Record<AgentPageView, string> = {
    sessions: PAGE.sessions,
    configuration: PAGE.configuration,
    automations: PAGE.automations,
    channels: PAGE.channels,
    analytics: PAGE.analytics,
}

/** This sidebar's filter has no agent choice. */
const NO_AGENTS: SwitchState = {kind: "ready", entries: []}

/** The sidebar of one agent: its pages, then its sessions by day. */
export const createAgentScope = (
    workspaceId: string,
    projectId: string,
    agentId: string,
): SidebarScope => {
    const place = sidebarPlace(workspaceId, projectId)
    const {projectURL} = place
    const scope = agentSessionsScope(agentId)

    const useList = (collapsed: boolean) =>
        useAtomValue(
            collapsed || !SIDEBAR_FEATURES.sessions
                ? sessionListOffAtom
                : sessionListAtomFamily(scope),
        )

    const useSelection = ({collapsed}: SidebarView): SidebarSelection => {
        const {query} = useRouter()
        const list = useList(collapsed)
        const filtered = useAtomValue(activeSessionFiltersAtomFamily(scope)).length > 0
        const pinned = (pinnedKey: string): SidebarSelection => ({mode: "route", pinnedKey})
        if (query.agent_id === agentId && isAgentPageView(query.view))
            return pinned(PAGE_OF_VIEW[query.view])
        const sessionId = query.session_id
        if (typeof sessionId !== "string") return {mode: "route"}
        // Its link names the agent only while the session is new; the list has the last word.
        const isNew =
            query.agent === agentId &&
            (list.kind !== "ready" ||
                (!filtered && !list.sessions.some((session) => session.sessionId === sessionId)))
        if (isNew) return pinned(PAGE.newSession)
        return pinned(collapsed ? PAGE.sessions : sessionRowKey(sessionId))
    }

    const usePages = (): SidebarPage[] => {
        const t = useT(sidebarCatalog)
        return useMemo(() => {
            const page = (
                view: AgentPageView,
                title: string,
                icon: SidebarPage["icon"],
            ): SidebarPage => ({
                key: PAGE_OF_VIEW[view],
                title,
                icon,
                link: agentPageHref(projectURL, agentId, view),
                matchLinks: [],
                prefetch: false,
            })
            return [
                {
                    key: PAGE.newSession,
                    title: t("sidebar.newSession"),
                    icon: <PlusIcon size={16} />,
                    link: agentEntryHref(projectURL, agentId),
                    matchLinks: [],
                    prefetch: false,
                    onClick: (event: MouseEvent) => {
                        event.preventDefault()
                        startBlankSession(projectURL, agentId)
                    },
                },
                page("sessions", t("sidebar.sessions"), <ChatsIcon size={16} />),
                page(
                    "configuration",
                    t("sidebar.page.configuration"),
                    <SlidersHorizontalIcon size={16} />,
                ),
                page(
                    "automations",
                    t("sidebar.page.automations"),
                    <ClockClockwiseIcon size={16} />,
                ),
                page("channels", t("sidebar.page.channels"), <BroadcastIcon size={16} />),
                page("analytics", t("sidebar.page.analytics"), <ChartLineIcon size={16} />),
            ]
        }, [t])
    }

    const useSections = ({collapsed}: SidebarView): SidebarSection[] => {
        const {query} = useRouter()
        const items = usePages()
        const list = useList(collapsed)
        useSyncLocalSessions(list)
        const button = useMemo(
            () =>
                SIDEBAR_FEATURES.sessionFilter ? (
                    <FilterMenu scope={scope} agents={NO_AGENTS} />
                ) : null,
            [],
        )
        const sessions = useSessionSection({
            place,
            scope,
            list,
            onRetry: useSetAtom(retrySessionsAtomFamily(scope)),
            openId: typeof query.session_id === "string" ? query.session_id : null,
            paging: "press",
            button,
        })
        return useMemo(
            () => [
                {kind: "pages", key: "agent", items, shortLimit: SHORT_PAGES},
                ...(sessions ? [sessions] : []),
            ],
            [items, sessions],
        )
    }

    const Header = () => {
        const t = useT(sidebarCatalog)
        const selected = useSelectedSidebar()
        const nameOf = useAgentNames([agentId])
        const toHome = selected.kind === "agent" && selected.from === "main"
        return (
            <InnerHeader
                back={{
                    label: t(toHome ? "sidebar.page.home" : "sidebar.page.agents"),
                    link: toHome ? `${projectURL}/apps` : `${projectURL}/agents`,
                    onClick: openMainSidebar,
                }}
            >
                <AgentSwitcher
                    place={place}
                    name={nameOf(agentId)}
                    icon={<AgentTile agentId={agentId} />}
                    agentId={agentId}
                />
            </InnerHeader>
        )
    }

    return {
        id: scope,
        useSelection,
        useSections,
        header: Header,
        footer: () => <SidebarFooter place={place} />,
    }
}
