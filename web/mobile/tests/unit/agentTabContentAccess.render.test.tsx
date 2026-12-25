// @vitest-environment jsdom
/** An agent tab whose agent is not in the list says why: deleted, no access, or a failed read. */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {atom, getDefaultStore} from "jotai"
import {afterEach, expect, it, vi} from "vitest"

const read = vi.hoisted(() => ({
    sharing: {isError: true, isFetching: false, error: null as unknown, refetch: vi.fn()},
}))
// One atom for the agent, as the app's atom family gives: a new one per render never settles.
const sharingAtom = atom({...read.sharing})
vi.mock("@agenta/entities/sharing", () => ({agentSharingQueryAtomFamily: () => sharingAtom}))
vi.mock("@agenta/entities/workflow", () => ({
    agentWorkflowsListQueryStateAtom: atom({data: [], isPending: false, isError: false}),
    invalidateWorkflowsListCache: vi.fn(),
}))
vi.mock("@/features/builder-page/AgentPane", () => ({AgentPane: () => <p>agent pane</p>}))

import {AgentTabContent} from "@/features/builder-page/AgentTabContent"

afterEach(cleanup)

const show = (status: number) => {
    getDefaultStore().set(sharingAtom, {
        ...read.sharing,
        error: Object.assign(new Error("failed"), {status}),
    })
    render(
        <AgentTabContent
            agentId="a1"
            builderSaveToolCallId={null}
            builderSaveRevisionId={null}
            onSectionOpened={() => undefined}
            guardRef={{current: null}}
            workspaceId="w1"
            projectId="p1"
            following={false}
            sessionRequest={null}
            onSessionRequestDone={() => undefined}
            tabRequest={null}
            onTabRequestDone={() => undefined}
        />,
    )
}

it("404 is a deleted agent and 403 is no access, neither with a retry", () => {
    show(404)
    expect(screen.getByText("This agent was deleted")).toBeTruthy()
    expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
    cleanup()
    show(403)
    expect(screen.getByText("You no longer have access to this agent")).toBeTruthy()
    expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
})

it("the tabs of the agent stay over the block, except for a deleted agent", () => {
    show(403)
    fireEvent.mouseDown(screen.getByRole("tab", {name: "Channels"}), {button: 0})
    expect(screen.getByRole("tab", {name: "Channels"}).getAttribute("aria-selected")).toBe("true")
    expect(screen.getByText("You no longer have access to this agent")).toBeTruthy()
    cleanup()
    show(500)
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(3)
    cleanup()
    show(404)
    expect(screen.queryByRole("tab")).toBeNull()
})

it("any other failure can be tried again", () => {
    show(500)
    fireEvent.click(screen.getByRole("button", {name: "Retry"}))
    expect(read.sharing.refetch).toHaveBeenCalledOnce()
})
