import {AgentPrivacyPanel} from "@agenta/entity-ui/sharing"
import {PaneBody} from "@agenta/ui/pane"

import {useAgentChannels} from "../agents/useAgentChannels"

import {useAgentPrivacyProps} from "./useAgentPrivacyProps"
import {useAgentRow} from "./useAgentRow"

export interface AccessTabProps {
    agentId: string
    workspaceId: string
    projectId: string
    /** Shows the agent's channels, from the line that says one is off. */
    onOpenChannels: () => void
}

/** The Access tab: who can see the agent and who owns it, applied at once. */
export const AccessTabBody = ({
    agentId,
    workspaceId,
    projectId,
    onOpenChannels,
}: AccessTabProps) => {
    const {row} = useAgentRow(agentId)
    const {connections} = useAgentChannels(agentId)
    const props = useAgentPrivacyProps({
        agentId,
        agentName: row?.name || row?.slug || "",
        workspaceId,
        projectId,
        connections,
        onOpenChannels,
    })
    return (
        <PaneBody>
            <AgentPrivacyPanel {...props} />
        </PaneBody>
    )
}
