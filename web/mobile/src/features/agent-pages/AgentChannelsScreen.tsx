import {useState} from "react"

import {useT} from "@agenta/i18n"
import agentPagesChannelsCatalog from "@agenta/i18n/catalogs/agentPages.channels"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import channelsPageCatalog from "@agenta/i18n/catalogs/channels.page"
import {PanePage, PaneRoot, PaneToastProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"

import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {useAgentRow} from "../agent-layout/useAgentRow"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {PAGE_GUTTERS_BLEED} from "../page-layout/pageFrame"
import {PageLayout} from "../page-layout/PageLayout"

import {AgentBuilderButton} from "./AgentBuilderButton"
import {AgentChannels} from "./AgentChannels"

/** The Channels page of one agent: the pane's channel rows and views, on a page. */
export const AgentChannelsScreen = ({
    workspaceId,
    projectId,
    agentId,
}: {
    workspaceId: string
    projectId: string
    agentId: string
}) => {
    const t = useT(agentSidebarCatalog, agentPagesChannelsCatalog, channelsPageCatalog)
    const phone = useIsPhone()
    useBindProjectContext(projectId)
    const {row} = useAgentRow(agentId)
    const agent = row?.name || row?.slug || t("channels.page.yourAgent")
    // An open channel view fills the page: its crumb and actions stay while its body scrolls.
    const [viewOpen, setViewOpen] = useState(false)
    const fill = viewOpen && !phone
    return (
        <PaneToastProvider>
            <PageLayout
                workspaceId={workspaceId}
                projectId={projectId}
                width="md"
                title={t("agentSidebar.channels")}
                description={t("agentPages.channels.intro", {agent})}
                actions={<AgentBuilderButton />}
                headClassName={fill ? "hidden" : undefined}
                fillBody={fill}
                paneToasts
            >
                {/* The pane's 12px inset sits on the page column's line; phone rows run edge to edge. */}
                <div
                    className={
                        phone
                            ? PAGE_GUTTERS_BLEED
                            : fill
                              ? "-mx-3 flex min-h-0 flex-1 flex-col"
                              : "-mx-3"
                    }
                >
                    <PanePage phone={phone} features={PANE_FEATURES.agentPage}>
                        <PaneRoot>
                            <AgentChannels
                                agentId={agentId}
                                workspaceId={workspaceId}
                                projectId={projectId}
                                page
                                onOpenViewChange={setViewOpen}
                            />
                        </PaneRoot>
                    </PanePage>
                </div>
            </PageLayout>
        </PaneToastProvider>
    )
}
