/** `/m/w/<ws>/p/<project>/agents/<agent>`, or the old `/w/...` address that redirects to it. */
const AGENT_PAGE = /^(?:\/m)?\/w\/[^/]+\/p\/([^/]+)\/agents\/([^/]+)\/?$/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The agent a chat link opens, when it is the page of an agent of `projectId` on this origin (the
 * link `agent_page_url` writes, also without its origin); null for any other link. A link to a view
 * of the page (`?view=`) or to anything under it is not the agent itself and returns null.
 */
export const agentIdOfLink = (href: string, projectId: string, origin: string): string | null => {
    // A relative spelling resolves against the chat's own address, not the origin.
    if (!/^https?:\/\//i.test(href) && !href.startsWith("/")) return null
    let url: URL
    try {
        url = new URL(href, origin)
    } catch {
        return null
    }
    if (url.origin !== origin || url.search || url.hash) return null
    const [, project, agent] = AGENT_PAGE.exec(url.pathname) ?? []
    if (!project || !agent || !UUID.test(agent)) return null
    return project.toLowerCase() === projectId.toLowerCase() ? agent.toLowerCase() : null
}
