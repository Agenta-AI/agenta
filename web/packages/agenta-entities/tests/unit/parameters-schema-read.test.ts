/** An agent whose type schema did not load says so: with no schema, no section of it is known. */
import {projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, expect, it, vi} from "vitest"

const {fetchAgTypeSchema} = vi.hoisted(() => ({fetchAgTypeSchema: vi.fn()}))
vi.mock("../../src/workflow/api", async (original) => ({
    ...(await original<typeof import("../../src/workflow/api")>()),
    fetchAgTypeSchema,
}))

import type {Workflow} from "../../src/workflow/core"
import {workflowMolecule} from "../../src/workflow/state/molecule"
import {
    agTypeSchemaAtomFamily,
    workflowLocalServerDataAtomFamily,
} from "../../src/workflow/state/store"

const ID = "local-schema-read"

const setup = (agent: Record<string, unknown>) => {
    const store = createStore()
    store.set(queryClientAtom, new QueryClient({defaultOptions: {queries: {retry: false}}}))
    store.set(projectIdAtom, "p1")
    store.set(sessionAtom, true)
    store.set(workflowLocalServerDataAtomFamily(ID), {
        id: ID,
        flags: {is_agent: true},
        data: {
            uri: "agenta:builtin:agent:v0",
            parameters: {agent: {}},
            schemas: {parameters: {type: "object", properties: {agent}}},
        },
    } as unknown as Workflow)
    const read = workflowMolecule.selectors.parametersSchemaRead(ID)
    store.sub(read, () => undefined)
    return () => store.get(read)
}

beforeEach(() => {
    fetchAgTypeSchema.mockReset()
    agTypeSchemaAtomFamily.remove("agent-template")
})

it("goes from loading to failed, and a retry keeps the failure until the schema is there", async () => {
    fetchAgTypeSchema.mockRejectedValueOnce(new Error("500"))
    const read = setup({"x-ag-type-ref": "agent-template"})
    expect(read().kind).toBe("loading")
    await vi.waitFor(() => expect(read().kind).toBe("failed"))

    let finish = (_: unknown) => {}
    fetchAgTypeSchema.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const failed = read()
    if (failed.kind === "failed") failed.onRetry()
    await vi.waitFor(() => expect(read()).toMatchObject({kind: "failed", retrying: true}))

    // A schema that leaves fields out did load.
    finish({type: "object"})
    await vi.waitFor(() => expect(read().kind).toBe("ready"))
})

it("reads nothing for a schema that is already whole", () => {
    const read = setup({"x-ag-type-ref": "agent-template", type: "object", properties: {llm: {}}})
    expect(read().kind).toBe("ready")
})
