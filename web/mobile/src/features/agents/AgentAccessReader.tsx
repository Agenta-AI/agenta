import type {ReactNode} from "react"

import type {AgentPrivacyProps} from "@agenta/entity-ui/sharing"

import {useAgentPrivacyProps} from "../agent-layout/useAgentPrivacyProps"
import {useAgentRow} from "../agent-layout/useAgentRow"

import {useAgentChannels} from "./useAgentChannels"

export interface AgentAccessReaderProps {
    agentId: string
    workspaceId: string
    projectId: string
    /** Shows the agent's channels, from the line that says one is off. */
    onOpenChannels: () => void
    children: (props: AgentPrivacyProps) => ReactNode
}

/** Reads who can see and own the agent, for the header's popover and dialog. */
export const AgentAccessReader = ({children, ...options}: AgentAccessReaderProps) => {
    const {row} = useAgentRow(options.agentId)
    const {connections} = useAgentChannels(options.agentId)
    return children(
        useAgentPrivacyProps({...options, agentName: row?.name || row?.slug || "", connections}),
    )
}
