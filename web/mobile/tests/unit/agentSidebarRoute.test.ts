import {describe, expect, it} from "vitest"

import {sidebarAfterRoute} from "@/features/agent-sidebar/agentSidebarRoute"
import type {SelectedSidebar} from "@/features/agent-sidebar/selectedSidebar"

const AGENT_PAGE = "/w/[workspace_id]/p/[project_id]/agents/[agent_id]"
const SESSION_PAGE = "/w/[workspace_id]/p/[project_id]/sessions/[session_id]"
const HOME = "/w/[workspace_id]/p/[project_id]/apps"
const main: SelectedSidebar = {kind: "main"}
const agent = (agentId: string): SelectedSidebar => ({kind: "agent", agentId, from: "agents"})

describe("sidebarAfterRoute", () => {
    it("shows an agent's sidebar on its own page, from the main sidebar and from the builder", () => {
        expect(sidebarAfterRoute(main, AGENT_PAGE, "a1")).toEqual(agent("a1"))
        expect(sidebarAfterRoute({kind: "builder"}, AGENT_PAGE, "a1")).toEqual(agent("a1"))
    })

    it("keeps the main sidebar on a session", () => {
        expect(sidebarAfterRoute(main, SESSION_PAGE, "a1")).toBeNull()
    })

    it("follows the page to another agent, and leaves the agent on Home", () => {
        expect(sidebarAfterRoute(agent("a1"), SESSION_PAGE, "a2")).toEqual(agent("a2"))
        expect(sidebarAfterRoute(agent("a1"), SESSION_PAGE, "a1")).toBeNull()
        expect(sidebarAfterRoute(agent("a1"), HOME, null)).toEqual(main)
    })
})
