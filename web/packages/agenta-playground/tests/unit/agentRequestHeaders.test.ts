/**
 * The chat sends the configuration it read, with the masked header values, and the
 * references that name the saved agent. The API and the agent service put the stored value
 * back from that agent: `api/oss/tests/pytest/unit/secrets/test_header_values_on_run.py`
 * runs this body (`_Platform.body`).
 */
import {createStore, type PrimitiveAtom} from "jotai"
import {describe, expect, it, vi} from "vitest"

vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const actual = (await importOriginal()) as any
    const {atom} = await import("jotai")
    const mk = <T>(init: T) => {
        const m = new Map<string, unknown>()
        return (id: string) => {
            if (!m.has(id)) m.set(id, atom<T>(init))
            return m.get(id)
        }
    }
    return {
        ...actual,
        workflowMolecule: {
            ...actual.workflowMolecule,
            selectors: {
                ...actual.workflowMolecule.selectors,
                invocationUrl: mk<string | null>("https://api.test/run"),
                configuration: mk<Record<string, unknown> | null>(null),
                data: mk<Record<string, unknown> | null>(null),
                isDirty: mk<boolean>(false),
            },
        },
        workflowAgentTemplateOverlayAtomFamily: mk<Record<string, unknown> | null>(null),
        workflowBuildKitUiStateAtomFamily: mk({enabled: true, disabledOps: []}),
        migrateBuildKitStateAtom: atom(null, () => undefined),
    }
})

import {workflowMolecule} from "@agenta/entities/workflow"

import {buildAgentRequest} from "../../src/state/execution/agentRequest"

const APP = "11111111-1111-4111-8111-111111111111"
const VARIANT = "22222222-2222-4222-8222-222222222222"
const REVISION = "33333333-3333-4333-8333-333333333333"
const MESSAGES = [{role: "user", content: "hi"}]
const MCPS = [
    {
        name: "search",
        connection: {
            type: "http",
            url: "https://mcp.example.com/mcp",
            headers: {"X-Api-Key": "sto****ng"},
        },
    },
]

const SECRET_SETUP = {
    "@ag.embed": {
        "@ag.references": {workflow: {slug: "__ag__request_secret"}},
        "@ag.selector": {path: "parameters.tool"},
    },
}

const build = async (isDirty: boolean) => {
    const store = createStore()
    const {configuration, data, isDirty: dirty} = workflowMolecule.selectors as any
    const set = (selector: any, value: unknown) =>
        store.set(selector(REVISION) as PrimitiveAtom<unknown>, value)
    set(configuration, {agent: {instructions: {agents_md: "saved"}, mcps: MCPS}})
    set(data, {id: REVISION, version: 1, workflow_id: APP, workflow_variant_id: VARIANT})
    set(dirty, isDirty)
    const request = await buildAgentRequest(REVISION, MESSAGES, {
        sessionId: "s-1",
        store,
        secretSetup: true,
    })
    return request?.requestBody as any
}

describe("buildAgentRequest with masked header values", () => {
    it.each([false, true])("names the saved agent (unsaved changes: %s)", async (isDirty) => {
        const body = await build(isDirty)

        expect(body.session_id).toBe("s-1")
        expect(body.references).toEqual({
            application: {id: APP},
            application_variant: {id: VARIANT},
            ...(isDirty ? {} : {application_revision: {id: REVISION, version: "1"}}),
        })
        expect(body.data.inputs).toEqual({messages: MESSAGES})
        expect(body.data.parameters.agent.mcps).toEqual(MCPS)
        expect(body.data.parameters.agent.tools).toEqual([SECRET_SETUP])
        expect(body.data).not.toHaveProperty("revision")
    })
})
