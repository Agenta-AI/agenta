import {createContext, useContext} from "react"

import type {AgentRef} from "./paneAgent"

/** Shows an agent beside the builder chat; resolves false when the person kept the open tab. */
export type OpenAgent = (agent: AgentRef) => void | Promise<boolean>

/** Null outside a builder chat. */
export const OpenAgentContext = createContext<OpenAgent | null>(null)

export const useOpenAgent = () => useContext(OpenAgentContext)
