import {createContext, useContext} from "react"

import type {PaneSaveStatus} from "@agenta/ui/pane"
import type {ViewRequest} from "@agenta/ui/view-stack"

import type {ConfigTab, PanelContent} from "./agentPanelState"

/** A view that something outside the panel asked for, and who waits for the answer. */
export interface PanelViewRequest {
    request: ViewRequest
    resolve: (opened: boolean) => void
}

/** What a panel content and its view chrome may ask of the panel host. */
export interface AgentPanelApi {
    content: PanelContent | null
    /** A header icon: the open content's icon closes the panel; another icon swaps it. Guarded. */
    toggle: (content: PanelContent) => Promise<boolean>
    /** Close the panel. Guarded by the leave guard. */
    close: () => Promise<boolean>
    configTab: ConfigTab
    setConfigTab: (tab: ConfigTab) => void
    /** The panel is a phone view: a content opens full screen with a back arrow. */
    phone: boolean
    /** A view the Configuration content opens next. Null: none. */
    viewRequest?: PanelViewRequest | null
    takeViewRequest?: () => void
    /** The contents this screen can show; the header offers an icon only for these. */
    available: Record<PanelContent, boolean>
    /** The saves of the configuration, for a phone: its header is the only bar there. */
    saveStatus?: PaneSaveStatus
}

export const AgentPanelContext = createContext<AgentPanelApi | null>(null)

export const useAgentPanel = (): AgentPanelApi => {
    const panel = useContext(AgentPanelContext)
    if (!panel) throw new Error("useAgentPanel must be used inside the agent layout")
    return panel
}
