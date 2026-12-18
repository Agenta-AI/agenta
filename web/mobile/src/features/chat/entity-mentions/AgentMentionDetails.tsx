import type {ReactNode} from "react"

import {workflowArtifactQueryAtomFamily} from "@agenta/entities/workflow"
import {useAtomValue} from "jotai"

import {EntityMentionCard} from "./EntityMentionCard"

/** An agent chip's hover card, from the agent's artifact. */
export const AgentMentionDetails = ({
    agentId,
    mark,
    fallbackName,
    onOpen,
}: {
    agentId: string
    mark: ReactNode
    fallbackName: string
    onOpen: () => void
}) => {
    const query = useAtomValue(workflowArtifactQueryAtomFamily(agentId))
    const agent = query.data
    return (
        <EntityMentionCard
            kind="agent"
            mark={mark}
            fallbackName={fallbackName}
            onOpen={onOpen}
            details={
                agent
                    ? {
                          state: "ready",
                          name: agent.name || agent.slug || fallbackName,
                          description: agent.description,
                      }
                    : query.isError || !query.isPending
                      ? {
                            state: "error",
                            retrying: "isFetching" in query && query.isFetching,
                            onRetry: () => void ("refetch" in query && query.refetch()),
                        }
                      : {state: "loading"}
            }
        />
    )
}
