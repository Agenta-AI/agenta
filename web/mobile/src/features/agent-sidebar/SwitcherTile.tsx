import {AgentChip} from "@agenta/entity-ui/agent"

/** 20 in the switcher row and in its panel. */
export type SwitcherTileSize = 16 | 20

/** The agent's Mark in the switcher: the app's one agent Mark, at the switcher's sizes. */
export const SwitcherTile = ({agentId, size}: {agentId: string; size: SwitcherTileSize}) => (
    <AgentChip workflowId={agentId} size={size} />
)
