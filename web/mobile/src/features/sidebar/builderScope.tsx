import {useMemo} from "react"

import {
    builderAgentRevisionIdQueryAtom,
    builderAgentWorkflowIdAtom,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    agentSessionsScope,
    retrySessionsAtomFamily,
    sessionListAtomFamily,
    sessionListOffAtom,
    type SessionListData,
    type SidebarPage,
    type SidebarScope,
    type SidebarSection,
    type SidebarSelection,
    type SidebarView,
} from "@agenta/navigation/sidebar"
import {IconTile} from "@agenta/ui/composed"
import {ChartLineIcon, ChatsIcon, PlusIcon, SparkleIcon} from "@phosphor-icons/react"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {useRouter} from "next/router"

import {openMainSidebar} from "../agent-sidebar/selectedSidebar"

import {AgentSwitcher} from "./AgentSwitcher"
import {InnerHeader} from "./InnerHeader"
import {PAGE} from "./pageKeys"
import {sidebarPlace} from "./place"
import {openSessionId} from "./routeSession"
import {SearchButton} from "./SearchButton"
import {sessionRowKey} from "./sessionKeys"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import {SidebarFooter} from "./SidebarFooter"
import {useSessionSection} from "./useSessionSection"
import {useSyncLocalSessions} from "./useSyncLocalSessions"

const NO_BUILDER = "agent-sidebar:none"
const SEARCH = SIDEBAR_FEATURES.builderSearch ? <SearchButton scope="builder" /> : null

/** The builder's sessions. The builder is an agent whose id the project answers first. */
const builderListAtom = atom((get): SessionListData => {
    const id = get(builderAgentWorkflowIdAtom)
    if (id) return get(sessionListAtomFamily(agentSessionsScope(id)))
    const revision = get(builderAgentRevisionIdQueryAtom)
    if (revision.isError) return {kind: "failed", retrying: revision.isFetching}
    // No builder in the project: its list is empty, which draws nothing.
    return revision.isPending || revision.data ? {kind: "loading"} : {kind: "off"}
})

const retryBuilderAtom = atom(null, (get, set) => {
    const id = get(builderAgentWorkflowIdAtom)
    if (id) set(retrySessionsAtomFamily(agentSessionsScope(id)))
    else void get(builderAgentRevisionIdQueryAtom).refetch()
})

/** The sidebar of the builder: a new session, its pages, then its sessions by day. */
export const createBuilderScope = (workspaceId: string, projectId: string): SidebarScope => {
    const place = sidebarPlace(workspaceId, projectId)
    const {projectURL} = place

    const useSelection = ({collapsed}: SidebarView): SidebarSelection => {
        const {query} = useRouter()
        const sessionId = openSessionId(query)
        if (sessionId)
            return {
                mode: "route",
                pinnedKey: collapsed ? PAGE.sessions : sessionRowKey(sessionId),
            }
        return {
            mode: "route",
            pinnedKey: query.view === "analytics" ? PAGE.analytics : undefined,
        }
    }

    const useSections = ({collapsed, surface}: SidebarView): SidebarSection[] => {
        const t = useT(sidebarCatalog)
        const {query} = useRouter()
        const builderId = useAtomValue(builderAgentWorkflowIdAtom)
        const list = useAtomValue(
            collapsed || !SIDEBAR_FEATURES.sessions ? sessionListOffAtom : builderListAtom,
        )
        useSyncLocalSessions(list)
        const items = useMemo(
            (): SidebarPage[] => [
                {
                    key: PAGE.newSession,
                    title: t("sidebar.newSession"),
                    icon: <PlusIcon size={16} />,
                    button: true,
                    link: `${projectURL}/builder`,
                },
                {
                    key: PAGE.sessions,
                    title: t("sidebar.sessions"),
                    icon: <ChatsIcon size={16} />,
                    link: `${projectURL}/sessions${builderId ? `?agent=${builderId}` : ""}`,
                    prefetch: false,
                },
                {
                    key: PAGE.analytics,
                    title: t("sidebar.page.analytics"),
                    icon: <ChartLineIcon size={16} />,
                    link: `${projectURL}/builder?view=analytics`,
                    prefetch: false,
                },
            ],
            [builderId, t],
        )
        const sessions = useSessionSection({
            place,
            scope: builderId ? agentSessionsScope(builderId) : NO_BUILDER,
            list,
            onRetry: useSetAtom(retryBuilderAtom),
            openId: openSessionId(query),
            paging: "press",
            button: surface === "phone" ? undefined : SEARCH,
            search: SEARCH,
        })
        return useMemo(
            () => [{kind: "pages", key: "builder", items}, ...(sessions ? [sessions] : [])],
            [items, sessions],
        )
    }

    const Header = ({collapsed}: SidebarView) => {
        const t = useT(sidebarCatalog)
        return (
            <InnerHeader
                back={{
                    label: t("sidebar.page.home"),
                    link: `${projectURL}/apps`,
                    onClick: openMainSidebar,
                }}
            >
                {collapsed ? null : (
                    <AgentSwitcher
                        place={place}
                        name={t("sidebar.page.builder")}
                        icon={
                            <IconTile
                                size={20}
                                className="ag-sb-tile -mx-0.5 bg-muted-foreground/14 text-muted-foreground"
                            >
                                <SparkleIcon />
                            </IconTile>
                        }
                    />
                )}
            </InnerHeader>
        )
    }

    return {
        id: "builder",
        useSelection,
        useSections,
        header: Header,
        footer: () => <SidebarFooter place={place} />,
    }
}
