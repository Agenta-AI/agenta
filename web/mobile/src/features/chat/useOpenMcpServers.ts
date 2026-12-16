import {useCallback, useContext} from "react"

import {revealConfigPaneAtom} from "@agenta/chat/state"
import {openAgentConfigSectionAtom} from "@agenta/shared/state"
import {useSetAtom} from "jotai"

import {AgentPanelContext} from "../agent-layout/agentPanelContext"

import {useIsBuilderChat} from "./builderChat"

/** Opens the agent's MCP servers in the Configuration pane; undefined where no pane shows them. */
export const useOpenMcpServers = (): (() => void) | undefined => {
    const builderChat = useIsBuilderChat()
    const panel = useContext(AgentPanelContext)
    const revealConfigPane = useSetAtom(revealConfigPaneAtom)
    const openSection = useSetAtom(openAgentConfigSectionAtom)
    const open = useCallback(() => {
        revealConfigPane()
        openSection("mcp")
    }, [openSection, revealConfigPane])
    return !builderChat && panel?.available.configuration ? open : undefined
}
