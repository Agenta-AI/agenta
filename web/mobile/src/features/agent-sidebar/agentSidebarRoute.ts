import {AGENT_ROUTE} from "./agentPages"
import type {SelectedSidebar} from "./selectedSidebar"

type Query = Record<string, string | string[] | undefined>

export const isBuilderRoute = (pathname: string): boolean =>
    pathname.endsWith("/builder/[[...chat]]")

const SESSION_ROUTE = /\/sessions\/\[session_id\]$/

/** The routes that belong to one agent: a session, and the agent route with its pages. */
const isAgentScopedRoute = (pathname: string): boolean =>
    SESSION_ROUTE.test(pathname) || AGENT_ROUTE.test(pathname)

export const routeSessionId = (pathname: string, query: Query): string | null =>
    SESSION_ROUTE.test(pathname) && typeof query.session_id === "string" ? query.session_id : null

/**
 * The agent a page belongs to, when the route names it: the agent route, or a session link that
 * carries `?agent=`. Null when the route does not say (a session page reads its row instead).
 */
export const routeAgentId = (pathname: string, query: Query): string | null => {
    if (AGENT_ROUTE.test(pathname) && typeof query.agent_id === "string") return query.agent_id
    if (SESSION_ROUTE.test(pathname) && typeof query.agent === "string" && query.agent)
        return query.agent
    return null
}

/**
 * The sidebar after a route change, or null to keep the current one.
 *
 * - Builder keeps the choice; leaving a Builder sidebar returns to main.
 * - Other pages outside an agent (Home, Settings, the Agents list) show main.
 * - A page of another agent, opened while an agent sidebar shows, switches it to that agent.
 * - An agent's own page shows that agent, however it was opened.
 * - A session opened from the main sidebar keeps the main sidebar.
 */
export const sidebarAfterRoute = (
    current: SelectedSidebar,
    pathname: string,
    pageAgentId: string | null,
): SelectedSidebar | null => {
    if (current.kind !== "agent" && pageAgentId && AGENT_ROUTE.test(pathname))
        return {kind: "agent", agentId: pageAgentId, from: "agents"}
    if (current.kind === "main") return null
    if (isBuilderRoute(pathname)) return null
    if (current.kind === "builder") return {kind: "main"}
    if (!isAgentScopedRoute(pathname)) return {kind: "main"}
    if (pageAgentId && pageAgentId !== current.agentId)
        return {kind: "agent", agentId: pageAgentId, from: current.from}
    return null
}
