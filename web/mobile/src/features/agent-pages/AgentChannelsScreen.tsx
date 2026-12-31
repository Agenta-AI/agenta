import {useState} from "react"

import {useT} from "@agenta/i18n"
import agentPagesChannelsCatalog from "@agenta/i18n/catalogs/agentPages.channels"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import channelsPageCatalog from "@agenta/i18n/catalogs/channels.page"
import {useIsPhone} from "@agenta/ui/phone"

import {useAgentRow} from "../agent-layout/useAgentRow"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {PAGE_GUTTERS_BLEED} from "../page-layout/pageFrame"
import {PageLayout} from "../page-layout/PageLayout"

import {AgentBuilderButton} from "./AgentBuilderButton"
import {AgentChannels} from "./AgentChannels"

// An open channel view (desktop) is its own header: the page head hides.
const OPEN_VIEW_HIDES_HEAD = "[&:has(~_*_[data-testid=agent-channels-open-view])]:hidden"

/** The Channels page of one agent: the Settings channel grid for this agent. */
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
        <PageLayout
            workspaceId={workspaceId}
            projectId={projectId}
            title={t("agentSidebar.channels")}
            description={t("agentPages.channels.intro", {agent})}
            actions={<AgentBuilderButton />}
            headClassName={OPEN_VIEW_HIDES_HEAD}
            fillBody={fill}
        >
            {/* On a phone the channel rows run edge to edge. */}
            <div
                className={
                    phone ? PAGE_GUTTERS_BLEED : fill ? "flex min-h-0 flex-1 flex-col" : undefined
                }
            >
                <AgentChannels
                    agentId={agentId}
                    workspaceId={workspaceId}
                    projectId={projectId}
                    page
                    onOpenViewChange={setViewOpen}
                />
            </div>
        </PageLayout>
    )
}
