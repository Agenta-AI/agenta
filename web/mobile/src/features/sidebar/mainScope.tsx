import {useCallback, useEffect, useMemo, type MouseEvent} from "react"

import {builderAgentWorkflowIdAtom} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    loadOlderSessionsAtomFamily,
    MAIN_SESSIONS_SCOPE,
    missingAgentAtom,
    retrySessionsAtomFamily,
    sessionListAtomFamily,
    sessionListOffAtom,
    type SidebarListGroup,
    type SidebarScope,
    type SidebarSection,
    type SidebarSelection,
    type SidebarView,
} from "@agenta/navigation/sidebar"
import {FilterMenu, ProjectMark, SidebarHeader, TriggerRow} from "@agenta/navigation-ui/sidebar"
import {SparkleIcon} from "@phosphor-icons/react"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {useRouter} from "next/router"

import {openAgentSidebar} from "../agent-sidebar/selectedSidebar"
import {agentEntryHref} from "../agents/agentEntry"
import {isBuilderAgent} from "../builder/isBuilderAgent"
import {openBuilderPage} from "../builder-page/builderSidebarState"
import {startBlankSession} from "../chat/useStartBlankSession"
import {hiddenSidebarSectionsAtom} from "../nav/sidebarSections"

import {PAGE} from "./pageKeys"
import {sidebarPlace, type SidebarPlace} from "./place"
import {ProjectMenu, useProjectName} from "./ProjectMenu"
import {openSessionId} from "./routeSession"
import {SearchButton} from "./SearchButton"
import {sessionRowKey} from "./sessionKeys"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import {SidebarFooter} from "./SidebarFooter"
import {useAgentSwitch} from "./useAgentSwitch"
import {useMainPages} from "./useMainPages"
import {usePageArrangement} from "./usePageArrangement"
import {useSessionSection} from "./useSessionSection"
import {useSyncLocalSessions} from "./useSyncLocalSessions"
import {useToggleSidebar} from "./useToggleSidebar"

/** The pages that show before "More" where height is short. */
const SHORT_PAGES = 3

const NOTHING_MISSING = atom(false)
const NO_ACTION = () => ({})
const SEARCH = SIDEBAR_FEATURES.searchEverything ? <SearchButton scope="everything" /> : null

const FilterButton = () => {
    // The filter lists agents by id; picking one is its own business.
    const project = useAgentSwitch(NO_ACTION)
    const builderId = useAtomValue(builderAgentWorkflowIdAtom)
    const t = useT(sidebarCatalog)
    // The builder is no agent of the project, but its sessions are in this list.
    const agents = useMemo(
        () =>
            SIDEBAR_FEATURES.builder && project.kind === "ready" && builderId
                ? {
                      ...project,
                      entries: [
                          ...project.entries,
                          {
                              key: builderId,
                              name: t("sidebar.page.builder"),
                              icon: <SparkleIcon size={16} />,
                          },
                      ],
                  }
                : project,
        [builderId, project, t],
    )
    return <FilterMenu scope={MAIN_SESSIONS_SCOPE} agents={agents} />
}

/** "+" and "Open" on an agent's heading. The builder's go to the builder page. */
const useHeadingActions = ({projectURL}: SidebarPlace) => {
    const t = useT(sidebarCatalog)
    return useCallback(
        (agentId: string, agent: string): Pick<SidebarListGroup, "add" | "enter"> => {
            if (!SIDEBAR_FEATURES.agentHeadingActions) return {}
            const builder = isBuilderAgent(agentId)
            if (builder && !SIDEBAR_FEATURES.builder) return {}
            return {
                add: {
                    link: builder ? `${projectURL}/builder` : agentEntryHref(projectURL, agentId),
                    label: t("sidebar.newSessionWith", {agent}),
                    onClick: builder
                        ? undefined
                        : (event: MouseEvent) => {
                              event.preventDefault()
                              startBlankSession(projectURL, agentId)
                          },
                },
                enter: {
                    label: t("sidebar.openAgent", {agent}),
                    onClick: () =>
                        builder ? openBuilderPage(projectURL) : openAgentSidebar(agentId, "main"),
                },
            }
        },
        [projectURL, t],
    )
}

const useMainSelection = ({collapsed}: SidebarView): SidebarSelection => {
    const {pathname, query} = useRouter()
    const sessionId = openSessionId(query)
    // The icon rail has no sessions: the Sessions page stands for the open one.
    if (sessionId)
        return {mode: "route", pinnedKey: collapsed ? PAGE.sessions : sessionRowKey(sessionId)}
    // A prompt's pages sit under /apps, which is Home's own link.
    if (/\/apps\/(archived|\[app_id\]\/(overview|playground))$/.test(pathname))
        return {mode: "route", pinnedKey: PAGE.prompts}
    return {mode: "route"}
}

/** The main sidebar: the pages, then every session of the project. */
export const createMainScope = (workspaceId: string, projectId: string): SidebarScope => {
    const place = sidebarPlace(workspaceId, projectId)

    const useSections = ({collapsed}: SidebarView): SidebarSection[] => {
        const {query} = useRouter()
        const {visible, arrange} = usePageArrangement(useMainPages(place.projectURL))
        const hidden = useAtomValue(hiddenSidebarSectionsAtom).includes("sessions")
        const listOn = SIDEBAR_FEATURES.sessions && !collapsed && !hidden
        const list = useAtomValue(
            listOn ? sessionListAtomFamily(MAIN_SESSIONS_SCOPE) : sessionListOffAtom,
        )
        useSyncLocalSessions(list)

        // An agent with a recent session but no row yet: read on, the list may be too short to scroll.
        const missing = useAtomValue(listOn ? missingAgentAtom : NOTHING_MISSING)
        const loadOlder = useSetAtom(loadOlderSessionsAtomFamily(MAIN_SESSIONS_SCOPE))
        useEffect(() => {
            if (missing) loadOlder()
        }, [list, loadOlder, missing])

        const button = useMemo(() => (SIDEBAR_FEATURES.sessionFilter ? <FilterButton /> : null), [])
        const sessions = useSessionSection({
            place,
            scope: MAIN_SESSIONS_SCOPE,
            list,
            onRetry: useSetAtom(retrySessionsAtomFamily(MAIN_SESSIONS_SCOPE)),
            openId: openSessionId(query),
            paging: "scroll",
            button,
            search: SEARCH,
            headingActions: useHeadingActions(place),
        })
        return useMemo(
            () => [
                {
                    kind: "pages",
                    key: "pages",
                    items: visible,
                    arrange: SIDEBAR_FEATURES.moreMenu ? arrange : undefined,
                    shortLimit: SHORT_PAGES,
                },
                ...(sessions ? [sessions] : []),
            ],
            [arrange, sessions, visible],
        )
    }

    const Header = () => (
        <SidebarHeader onToggle={useToggleSidebar()}>
            <ProjectMenu
                place={place}
                side="bottom"
                trigger={
                    <TriggerRow icon={<ProjectMark />} name={useProjectName(place)} arrow="hover" />
                }
            />
        </SidebarHeader>
    )

    return {
        id: "main",
        useSelection: useMainSelection,
        useSections,
        header: Header,
        footer: () => <SidebarFooter place={place} />,
    }
}
