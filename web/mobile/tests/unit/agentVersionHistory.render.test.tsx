// @vitest-environment jsdom
//
// The version history view: which version it opens on, which one Revert is for, and that every
// version is reachable on a phone. The revisions are plain atoms.
import type * as workflow from "@agenta/entities/workflow"
import type * as playground from "@agenta/playground/state"
import {agentVersionHistoryView} from "@agenta/playground-ui/agent-version-history"
import {PaneLayoutProvider} from "@agenta/ui/pane"
import {useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {revert} = vi.hoisted(() => ({
    revert: vi.fn(async () => true),
}))

vi.mock("@agenta/entities/workflow", async (original) => {
    const {atom} = await import("jotai")
    // Version 3 holds the configuration of version 1 again.
    const model: Record<string, string> = {"rev-1": "opus", "rev-2": "haiku", "rev-3": "opus"}
    const revisions = [1, 2, 3].map((version) => ({
        id: `rev-${version}`,
        version,
        message: `Change ${version}`,
    }))
    const configuration = Object.fromEntries(
        Object.entries(model).map(([id, name]) => [id, atom({agent: {llm: {model: name}}})]),
    )
    const none = atom(null)
    const configurationOf = (id: string) => configuration[id] ?? none
    const query = atom({
        isPending: false,
        isError: false,
        isFetching: false,
        refetch: async () => undefined,
    })
    const list = atom(revisions)
    const real = await original<typeof workflow>()
    return {
        ...real,
        workflowRevisionsByWorkflowQueryAtomFamily: () => query,
        workflowRevisionsByWorkflowListDataAtomFamily: () => list,
        workflowMolecule: {
            ...real.workflowMolecule,
            selectors: {
                ...real.workflowMolecule.selectors,
                configuration: configurationOf,
                serverConfiguration: configurationOf,
                data: () => none,
                serverData: () => none,
            },
        },
    }
})
vi.mock("@agenta/playground/state", async (original) => {
    const {atom} = await import("jotai")
    return {
        ...(await original<typeof playground>()),
        revertAgentRevisionAtom: atom(null, (_get, _set, params: unknown) =>
            (revert as (params: unknown) => Promise<boolean>)(params),
        ),
    }
})

const Opener = () => {
    const stack = useViewStack()
    return (
        <button
            onClick={() =>
                void stack.open(agentVersionHistoryView, {workflowId: "agent-1"}, {kind: "project"})
            }
        >
            open
        </button>
    )
}

const openHistory = async (kind: "page" | "phone" = "page") => {
    render(
        <PaneLayoutProvider layout={{kind}}>
            <ViewStackHost rootTitle="Agent">
                <Opener />
            </ViewStackHost>
        </PaneLayoutProvider>,
    )
    fireEvent.click(screen.getByText("open"))
    await screen.findByText("Version 3", undefined, {timeout: 10_000})
}

const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", {name})

beforeEach(() => {
    revert.mockClear()
})
afterEach(cleanup)

describe("version history", () => {
    it("opens on the newest version, which cannot be reverted to", async () => {
        await openHistory()
        expect((await button("Revert")).disabled).toBe(true)
        expect(
            document.querySelector('[aria-pressed="true"], [aria-current="true"]')?.textContent,
        ).toContain("Version 3")
    })

    it("does not revert to a version equal to the latest", async () => {
        await openHistory()
        fireEvent.click(screen.getByText("Version 1"))
        expect((await button("Revert to version 1")).disabled).toBe(true)
    })

    it("on a phone, the oldest version opens with its Revert", async () => {
        await openHistory("phone")
        expect(screen.queryByRole("button", {name: "Revert"})).toBeNull()
        fireEvent.click(screen.getByText("Version 1"))
        expect(await button("Revert to version 1")).toBeTruthy()
        expect(screen.getByText("Change 1")).toBeTruthy()
    })

    it("reverts after the question, and the button says so while it runs", async () => {
        let finish = (_: boolean) => {}
        revert.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
        await openHistory()
        fireEvent.click(screen.getByText("Version 2"))
        fireEvent.click(await button("Revert to version 2"))
        fireEvent.click(await button("Revert"))
        expect((await button("Reverting")).getAttribute("aria-busy")).toBe("true")
        expect(revert).toHaveBeenCalledWith({revisionId: "rev-3", targetRevisionId: "rev-2"})
        finish(true)
        await waitFor(() => expect(screen.queryByRole("button", {name: "Reverting"})).toBeNull())
    })
})
