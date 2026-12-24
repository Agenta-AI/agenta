import {AgentChip} from "@agenta/entity-ui/agent"
import {IconTile} from "@agenta/ui/composed"

import type {EntityLink} from "./entityLink"
import {ENTITY_ICONS} from "./entityMentionKinds"

/** The entity's 24px Mark: an agent's own, else the kind's icon. */
export const EntityMark = ({entity}: {entity: EntityLink}) => {
    if (entity.kind === "agent") return <AgentChip workflowId={entity.ref} size={24} />
    const Icon = ENTITY_ICONS[entity.kind]
    return (
        <IconTile size={24} aria-hidden>
            <Icon size={14} />
        </IconTile>
    )
}
