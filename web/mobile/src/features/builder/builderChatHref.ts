/** The builder page path of one builder chat, below the project URL. */
export const builderChatPath = (sessionId: string) => `/builder/${encodeURIComponent(sessionId)}`

/**
 * The builder page link of one builder chat, with the item of the screen in its pane
 * (`?tab=agent:<id>`, `?tab=automation:<id>`). The builder page (task 27) reads the same link.
 */
export const builderChatHref = ({
    workspaceId,
    projectId,
    sessionId,
    tab,
}: {
    workspaceId: string
    projectId: string
    sessionId: string
    tab?: {kind: "agent" | "automation"; id: string} | null
}) => {
    const path = `/w/${workspaceId}/p/${projectId}${builderChatPath(sessionId)}`
    return tab ? `${path}?tab=${encodeURIComponent(`${tab.kind}:${tab.id}`)}` : path
}
