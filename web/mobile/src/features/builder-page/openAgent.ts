import {createContext, useContext} from "react"

import type {ViewRequest} from "@agenta/ui/view-stack"

import type {AgentRef} from "./paneAgent"

/** Shows an agent beside the builder chat, with `view` over it; false when the person kept the tab. */
export type OpenAgent = (agent: AgentRef, view?: ViewRequest) => void | Promise<boolean>

/** Null outside a builder chat. */
export const OpenAgentContext = createContext<OpenAgent | null>(null)

export const useOpenAgent = () => useContext(OpenAgentContext)
