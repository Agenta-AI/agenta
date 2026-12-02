import {useCallback} from "react"

import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {useStore} from "jotai"

import type {AgentRef} from "./paneAgent"

/** Names a picked agent id from the project's agent list. */
export const useAgentRefOf = () => {
    const store = useStore()
    return useCallback(
        (agentId: string): AgentRef => {
            const agent = store
                .get(agentWorkflowsListQueryStateAtom)
                .data?.find((a) => a.id === agentId)
            return {id: agentId, name: agent?.name || agent?.slug || ""}
        },
        [store],
    )
}
