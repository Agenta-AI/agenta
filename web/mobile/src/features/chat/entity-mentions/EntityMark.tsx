import {AgentMark} from "@agenta/chat/components"
import {IconTile} from "@agenta/ui/composed"

import type {EntityLink} from "./entityLink"
import {ENTITY_ICONS} from "./entityMentionKinds"

/** The entity's 24px Mark: an agent's own icon and colours, else the kind's product icon. */
export const EntityMark = ({entity}: {entity: EntityLink}) => {
    if (entity.kind === "agent") return <AgentMark workflowId={entity.ref} />
    const Icon = ENTITY_ICONS[entity.kind]
    return (
        <IconTile size={24} aria-hidden>
            <Icon size={14} />
        </IconTile>
    )
}
