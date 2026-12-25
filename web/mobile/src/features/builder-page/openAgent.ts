import {createContext, useContext} from "react"

import type {ViewRequest} from "@agenta/ui/view-stack"

import type {AgentRef} from "./paneAgent"

/**
 * Shows an agent beside the builder chat, with `view` open over it; resolves false when the person
 * kept the open tab. A host that leaves for the agent's own page returns nothing and opens no view.
 */
export type OpenAgent = (agent: AgentRef, view?: ViewRequest) => void | Promise<boolean>

/** Null outside a builder chat. */
export const OpenAgentContext = createContext<OpenAgent | null>(null)

export const useOpenAgent = () => useContext(OpenAgentContext)
