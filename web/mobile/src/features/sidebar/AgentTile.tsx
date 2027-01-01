import {agentIconAtomFamily} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent-chip"
import {AgentIcon} from "@agenta/ui/agent-icon"
import {RobotIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

/**
 * An agent's own icon and color: 20px in the place of a 16px icon, 22px for 18px on a phone, so
 * names stay in one line.
 */
export const AgentTile = ({agentId}: {agentId: string}) => (
    <AgentChip workflowId={agentId} size={20} className="ag-sb-tile -mx-0.5" />
)

/** The same icon with no tile and no color, in the size of a page's icon. */
export const AgentPlainIcon = ({agentId}: {agentId: string}) => {
    const icon = useAtomValue(agentIconAtomFamily(agentId))
    return icon ? <AgentIcon path={icon.path} size={16} /> : <RobotIcon size={16} />
}
