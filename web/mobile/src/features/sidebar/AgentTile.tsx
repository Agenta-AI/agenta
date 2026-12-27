import {AgentChip} from "@agenta/entity-ui/agent-chip"

/** An agent's own icon and color: 20px in the place of a 16px icon, so names stay in one line. */
export const AgentTile = ({agentId}: {agentId: string}) => (
    <AgentChip workflowId={agentId} size={20} className="-mx-0.5" />
)
