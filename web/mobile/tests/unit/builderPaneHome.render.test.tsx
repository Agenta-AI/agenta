// @vitest-environment jsdom
/**
 * The pane home in three sections (design D14): the chat's tabs or the empty state, the three most
 * recently updated agents and "Search all N agents", and the chat's Files and Settings, and the
 * builder's own Configuration.
 */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, describe, expect, it, vi} from "vitest"

const list = vi.hoisted(() => ({
    agents: [] as Record<string, unknown>[],
    failed: false,
    retried: 0,
}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        agentWorkflowsListQueryStateAtom: atom(() => ({data: list.agents, isError: list.failed})),
        invalidateWorkflowsListCache: () => (list.retried += 1),
    }
})
// The agent's own icon reads workflow data this test does not seed.
vi.mock("@agenta/entity-ui/agent", () => ({AgentChip: () => null}))

import {BuilderPaneHome} from "@/features/builder-page/BuilderPaneHome"
import type {BuilderTab} from "@/features/builder-page/builderTabs"

const agent = (n: number, updated: string) => ({
    id: `agent-${n}`,
    slug: `agent-${n}`,
    name: `Agent ${n}`,
    description: `Does job ${n}.`,
    updated_at: updated,
})

const home = (tabs: BuilderTab[] = []) => {
    const props = {
        tabs,
        label: (tab: BuilderTab) => tab.name ?? tab.kind,
        onOpenTab: vi.fn(),
        onOpenAgent: vi.fn(),
        onOpenFiles: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenConfiguration: vi.fn(),
    }
    render(
        <Provider store={createStore()}>
            <BuilderPaneHome {...props} />
        </Provider>,
    )
    return props
}

// cmdk measures its list and scrolls to the picked row; jsdom has neither.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}
Element.prototype.scrollIntoView ??= () => undefined

afterEach(cleanup)

describe("BuilderPaneHome", () => {
    it("shows the empty state, the three latest agents, the search of all 7, Files and Settings", () => {
        list.agents = [
            agent(1, "2026-11-01T00:00:00Z"),
            agent(2, "2026-11-30T00:00:00Z"),
            agent(3, "2026-11-02T00:00:00Z"),
            agent(4, "2026-11-29T00:00:00Z"),
            agent(5, "2026-11-03T00:00:00Z"),
            agent(6, "2026-11-28T00:00:00Z"),
            agent(7, "2026-11-04T00:00:00Z"),
        ]
        home()
        expect(screen.getByText(/Nothing open yet\./)).toBeTruthy()
        const agentRows = screen
            .getAllByRole("button")
            .map((button) => button.textContent)
            .filter((text) => text?.startsWith("Agent "))
        expect(agentRows).toEqual(["Agent 2", "Agent 4", "Agent 6"])
        expect(screen.getByText("Search all 7 agents")).toBeTruthy()
    })

    it("opens an agent row as a tab, and Files and Settings as their tabs", () => {
        list.agents = [agent(1, "2026-11-01T00:00:00Z")]
        const props = home()
        fireEvent.click(screen.getByText("Agent 1"))
        expect(props.onOpenAgent).toHaveBeenCalledWith({id: "agent-1", name: "Agent 1"})
        fireEvent.click(screen.getByText("Files"))
        expect(props.onOpenFiles).toHaveBeenCalled()
        fireEvent.click(screen.getByText("Settings"))
        expect(props.onOpenSettings).toHaveBeenCalled()
    })

    it("opens the builder's own Configuration as its tab", () => {
        list.agents = []
        const props = home()
        fireEvent.click(screen.getByText("Configuration"))
        expect(props.onOpenConfiguration).toHaveBeenCalled()
    })

    it("lists the chat's tabs, and a row opens its tab", () => {
        list.agents = []
        const tab: BuilderTab = {kind: "agent", id: "agent-9", name: "Email Summary"}
        const props = home([tab])
        expect(screen.queryByText(/Nothing open yet/)).toBeNull()
        fireEvent.click(screen.getByText("Email Summary"))
        expect(props.onOpenTab).toHaveBeenCalledWith(tab)
    })

    it("shows no agent rows and no search row when the project has no agents", () => {
        list.agents = []
        home()
        expect(screen.getByText(/No agents yet\./)).toBeTruthy()
        expect(screen.queryByText(/Search/)).toBeNull()
    })

    it("says that the agents did not load, and not that there are none", () => {
        list.agents = []
        list.failed = true
        home()
        list.failed = false
        expect(screen.queryByText(/No agents yet/)).toBeNull()
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(list.retried).toBe(1)
    })

    it("searches names and descriptions, and clears a search with no match", () => {
        list.agents = [agent(1, "2026-11-01T00:00:00Z"), agent(2, "2026-11-02T00:00:00Z")]
        const props = home()
        fireEvent.click(screen.getByText("Search all 2 agents"))
        const field = screen.getByPlaceholderText("Search agents")
        fireEvent.change(field, {target: {value: "zz"}})
        fireEvent.click(screen.getByRole("button", {name: "Clear search"}))
        fireEvent.change(field, {target: {value: "job 2"}})
        const options = screen.getAllByRole("option")
        expect(options.map((option) => option.textContent)).toEqual(["Agent 2"])
        fireEvent.click(options[0])
        expect(props.onOpenAgent).toHaveBeenCalledWith({id: "agent-2", name: "Agent 2"})
    })
})
