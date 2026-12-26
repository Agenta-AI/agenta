// @vitest-environment jsdom
/** The agent's Automations page: the List/Cards switch shows only where cards can show. */
import type {ReactNode} from "react"

import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("@agenta/automation-ui", async (original) => ({
    ...(await original<typeof import("@agenta/automation-ui")>()),
    useAgentAutomations: () => ({
        load: {schedules: {kind: "loading"}, events: {kind: "loading"}},
        references: null,
    }),
}))
vi.mock("@/features/agent-layout/AgentConfigHost", () => ({AgentConfigHost: () => null}))
vi.mock("@/features/agent-layout/AutomationsTab", () => ({AutomationsTab: () => null}))
vi.mock("@/features/agent-pages/AgentBuilderButton", () => ({AgentBuilderButton: () => null}))
vi.mock("@/features/agent-pages/ReportViewsOpen", () => ({ReportViewsOpen: () => null}))
vi.mock("@/features/agent-pages/useConfigurationRevision", () => ({
    useConfigurationRevision: () => ({revisionId: "r-1", failed: false, retrying: false}),
}))
vi.mock("@/features/automations/AutomationFilterMenu", () => ({AutomationFilterMenu: () => null}))
vi.mock("@/features/automations/automationView", () => ({automationNewView: {}}))
vi.mock("@/features/automations/useAutomationRunNow", () => ({
    useStartAutomationRun: () => ({start: vi.fn()}),
}))
vi.mock("@/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermissionState: () => ({allowed: true, pending: false}),
}))
vi.mock("@/features/education/HowThisWorksButton", () => ({HowThisWorksButton: () => null}))
vi.mock("@/features/page-layout/PageLayout", () => ({
    PageLayout: ({actions}: {actions: ReactNode}) => <div>{actions}</div>,
}))

import {AgentAutomationsScreen} from "@/features/agent-pages/AgentAutomationsScreen"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const showAt = (width: number) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
        matches: width <= Number(/max-width: ([\d.]+)px/.exec(query)?.[1] ?? 0),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }))
    render(<AgentAutomationsScreen workspaceId="w" projectId="p" agentId="a-1" />)
}

it.each([
    [700, 0],
    [1512, 1],
])("at %ipx", (width, count) => {
    showAt(width)
    expect(screen.queryAllByLabelText("Show as cards")).toHaveLength(count)
})
