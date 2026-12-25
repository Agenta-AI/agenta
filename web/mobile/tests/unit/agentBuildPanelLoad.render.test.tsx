// @vitest-environment jsdom
/** The Agent tab with no schema shows one error, never the few sections that need no schema. */
import type * as workflow from "@agenta/entities/workflow"
import {AgentBuildPanel} from "@agenta/playground-ui/agent-build"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {atom, getDefaultStore} from "jotai"
import {afterEach, expect, it, vi} from "vitest"

const onRetry = vi.hoisted(() => vi.fn())
const read = atom<workflow.SchemaRead>({kind: "failed", retrying: false, onRetry})
vi.mock("@agenta/entities/workflow", async (original) => {
    const real = await original<typeof workflow>()
    return {
        ...real,
        workflowMolecule: {
            ...real.workflowMolecule,
            selectors: {...real.workflowMolecule.selectors, parametersSchemaRead: () => read},
        },
    }
})
vi.mock("@agenta/entity-ui/drill-in", async (original) => ({
    ...(await original<object>()),
    PlaygroundConfigSection: () => <p>sections</p>,
}))

afterEach(cleanup)

it("reads again on Retry and then shows the sections", () => {
    render(<AgentBuildPanel revisionId="rev-1" />)
    expect(screen.getByRole("alert").textContent).toContain("Could not load this agent")
    expect(screen.queryByText("sections")).toBeNull()
    fireEvent.click(screen.getByRole("button", {name: "Retry"}))
    expect(onRetry).toHaveBeenCalledOnce()
    act(() => getDefaultStore().set(read, {kind: "ready"}))
    expect(screen.getByText("sections")).toBeTruthy()
})
