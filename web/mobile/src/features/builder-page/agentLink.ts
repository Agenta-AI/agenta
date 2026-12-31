import {entityOfLink} from "../chat/entity-mentions/entityLink"

/**
 * The agent a chat link opens, when it is the page of an agent of `projectId` on this origin (the
 * link `agent_page_url` writes, also without its origin); null for any other link.
 */
export const agentIdOfLink = (href: string, projectId: string, origin: string): string | null => {
    const entity = entityOfLink(href, projectId, origin)
    return entity?.kind === "agent" ? entity.ref : null
}
