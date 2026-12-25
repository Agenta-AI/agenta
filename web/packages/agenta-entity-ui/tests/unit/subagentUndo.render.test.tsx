/**
 * Undo of a removed subagent, after auto-save made a new revision: the entry goes into the new
 * revision, never into the one it was removed from, and not into another agent.
 */
import {act, createElement} from "react"

import {atom, createStore, Provider, type PrimitiveAtom} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {fx, toast} = vi.hoisted(() => ({
    fx: {
        configurations: new Map<string, unknown>(),
    },
    toast: vi.fn(),
}))

const configurationOf = (id: string) => {
    if (!fx.configurations.has(id)) fx.configurations.set(id, atom(null))
    return fx.configurations.get(id) as PrimitiveAtom<unknown>
}
const noSchema = atom(null)
const workflowIds = {"rev-1": atom("wf-1"), "rev-2": atom("wf-1"), other: atom("wf-2")}

vi.mock("@agenta/entities/workflow", async (original) => ({
    ...(await original<object>()),
    workflowMolecule: {
        selectors: {
            configuration: (id: string) => configurationOf(id),
            serverConfiguration: (id: string) => configurationOf(id),
            workflowId: (id: keyof typeof workflowIds) => workflowIds[id],
        },
        actions: {
            updateConfiguration: atom(null, (_get, set, id: string, next: unknown) =>
                set(configurationOf(id), next),
            ),
        },
    },
}))
vi.mock("../../src/DrillInView/components/PlaygroundConfigSection/atoms", async (original) => ({
    ...(await original<object>()),
    moleculeSchemaAtPath: () => noSchema,
}))
vi.mock("@agenta/ui/pane", async (original) => ({
    ...(await original<object>()),
    usePaneToast: () => ({show: toast, dismiss: () => undefined}),
}))

import {AgentEditorContext} from "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter"
import {useSubagentRemoval} from "../../src/DrillInView/SchemaControls/agentTemplate/useSubagentRemoval"

import {byText, click} from "./domHelpers"

const helper = {type: "reference", ref_by: "variant", slug: "helper"}
const mail = {type: "gateway_connection"}

let root: Root
let host: HTMLDivElement

const Remove = () => {
    const remove = useSubagentRemoval("rev-1")
    return createElement(
        "button",
        {onClick: () => remove({kind: "entry", tool: helper}, "Helper")},
        "remove",
    )
}

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    fx.configurations.clear()
    toast.mockReset()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

/** Removes the subagent from rev-1, then shows `shown` with `mail` as its only tool. */
const removeThenShow = async (shown: keyof typeof workflowIds) => {
    const store = createStore()
    store.set(configurationOf("rev-1"), {agent: {tools: [helper, mail]}})
    let current: string = "rev-1"
    const editor = {revisionId: "rev-1", readOnly: false, currentRevisionId: () => current}
    await act(async () =>
        root.render(
            createElement(
                Provider,
                {store},
                createElement(AgentEditorContext.Provider, {value: editor}, createElement(Remove)),
            ),
        ),
    )
    await click(byText("remove"))
    // The view closes and the pane shows the other revision.
    await act(async () => root.render(null))
    store.set(configurationOf(shown), {agent: {tools: [mail]}})
    current = shown
    toast.mock.calls[0][0].action.onSelect()
    return (id: string) => store.get(configurationOf(id))
}

describe("Undo of a removed subagent", () => {
    it("writes the revision on screen, after auto-save moved it", async () => {
        const configuration = await removeThenShow("rev-2")
        expect(configuration("rev-2")).toEqual({agent: {tools: [helper, mail]}})
        expect(configuration("rev-1")).toEqual({agent: {tools: [mail]}})
    })

    it("does nothing once the pane shows another agent", async () => {
        const configuration = await removeThenShow("other")
        expect(configuration("other")).toEqual({agent: {tools: [mail]}})
    })
})
