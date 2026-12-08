import {workflowArtifactQueryAtomFamily} from "@agenta/entities/workflow"
import {useAtomValue} from "jotai"

import {EntityMentionCard} from "./EntityMentionCard"

/** An agent chip's hover card, from the agent's artifact. */
export const AgentMentionDetails = ({
    agentId,
    fallbackName,
    onOpen,
}: {
    agentId: string
    fallbackName: string
    onOpen: () => void
}) => {
    const query = useAtomValue(workflowArtifactQueryAtomFamily(agentId))
    const agent = query.data
    return (
        <EntityMentionCard
            kind="agent"
            fallbackName={fallbackName}
            onOpen={onOpen}
            details={
                agent
                    ? {
                          state: "ready",
                          name: agent.name || agent.slug || fallbackName,
                          description: agent.description,
                          facts: [],
                      }
                    : query.isError || !query.isPending
                      ? {state: "error"}
                      : {state: "loading"}
            }
        />
    )
}
