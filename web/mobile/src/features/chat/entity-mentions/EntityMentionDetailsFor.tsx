import {AgentMentionDetails} from "./AgentMentionDetails"
import {AutomationMentionDetails} from "./AutomationMentionDetails"
import type {EntityLink} from "./entityLink"
import {EntityMark} from "./EntityMark"
import {SessionMentionDetails} from "./SessionMentionDetails"
import {SkillMentionDetails} from "./SkillMentionDetails"

/** The hover card for the kind of entity a chip names; it reads only once the card opens. */
export const EntityMentionDetailsFor = ({
    entity,
    projectId,
    fallbackName,
    onOpen,
}: {
    entity: EntityLink
    projectId: string
    fallbackName: string
    onOpen: () => void
}) => {
    const shared = {mark: <EntityMark entity={entity} />, fallbackName, onOpen}
    switch (entity.kind) {
        case "agent":
            return <AgentMentionDetails agentId={entity.ref} {...shared} />
        case "skill":
            return <SkillMentionDetails slug={entity.ref} {...shared} />
        case "automation":
            return <AutomationMentionDetails automationId={entity.ref} {...shared} />
        case "session":
            return (
                <SessionMentionDetails projectId={projectId} sessionId={entity.ref} {...shared} />
            )
    }
}
