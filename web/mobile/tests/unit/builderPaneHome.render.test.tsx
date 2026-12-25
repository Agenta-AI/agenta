// @vitest-environment jsdom
/**
 * The pane home in three sections (design D14): the chat's tabs or the empty state, the three most
 * recently updated agents and "Search all N agents", and the chat's Files and Settings, and the
 * builder's own Configuration.
 */
import type {ReactNode} from "react"

import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, describe, expect, it, vi} from "vitest"

const list = vi.hoisted(() => ({agents: [] as Record<string, unknown>[]}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {agentWorkflowsListQueryStateAtom: atom(() => ({data: list.agents}))}
})
vi.mock("@/features/builder-page/AgentPicker", () => ({
    AgentPicker: ({trigger}: {trigger: ReactNode}) => (
        <div data-testid="agent-picker">{trigger}</div>
    ),
}))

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
        expect(
            screen.getByText(
                "Nothing open yet. The agents the builder creates or changes in this chat show up here.",
            ),
        ).toBeTruthy()
        const agentRows = screen
            .getAllByRole("button")
            .map((button) => button.textContent)
            .filter((text) => text?.startsWith("Agent "))
        expect(agentRows).toEqual([
            "Agent 2Does job 2.",
            "Agent 4Does job 4.",
            "Agent 6Does job 6.",
        ])
        expect(screen.getByText("Search all 7 agents")).toBeTruthy()
        expect(screen.getByText("Files of this chat")).toBeTruthy()
        expect(screen.getByText("Model providers")).toBeTruthy()
    })

    it("opens an agent row as a tab, and Files and Settings as their tabs", () => {
        list.agents = [agent(1, "2026-11-01T00:00:00Z")]
        const props = home()
        fireEvent.click(screen.getByText("Agent 1"))
        expect(props.onOpenAgent).toHaveBeenCalledWith({id: "agent-1", name: "Agent 1"})
        fireEvent.click(screen.getByText("Files of this chat"))
        expect(props.onOpenFiles).toHaveBeenCalled()
        fireEvent.click(screen.getByText("Model providers"))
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
        expect(screen.queryByTestId("agent-picker")).toBeNull()
        expect(screen.queryByText(/Search/)).toBeNull()
    })
})
