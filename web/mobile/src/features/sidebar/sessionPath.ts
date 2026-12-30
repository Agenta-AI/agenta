import type {SidebarSession} from "@agenta/navigation/sidebar"
import {sessionRoutePath} from "@agenta/sessions/link"

import {builderChatPath} from "../builder/builderChatHref"
import {isBuilderAgent} from "../builder/isBuilderAgent"

/** A session's page. The builder's sessions open on the builder page. */
export const sessionPath = (
    projectURL: string,
    {sessionId, agentId}: Pick<SidebarSession, "sessionId" | "agentId">,
) =>
    isBuilderAgent(agentId)
        ? `${projectURL}${builderChatPath(sessionId)}`
        : sessionRoutePath(projectURL, sessionId)
