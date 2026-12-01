// @vitest-environment jsdom
/**
 * The shared create core with a template load: it hands back the builder's first message that
 * the create-only load composed.
 */
import {act, createElement} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {load} = vi.hoisted(() => ({load: vi.fn()}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        createEphemeralAppFromTemplate: () => Promise.resolve("local-1"),
        createWorkflowFromEphemeralAtom: atom(null, () => undefined),
        generateSlug: (name: string) => name,
        loadAgentTemplateFromEphemeralAtom: atom(null, (_get, _set, params: unknown) =>
            load(params),
        ),
    }
})

import {useCreateAgent} from "../../../packages/agenta-home-ui/src/useCreateAgent"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: Root
let create: ReturnType<typeof useCreateAgent>

beforeEach(async () => {
    load.mockReset().mockResolvedValue({
        workflow_id: "agent-1",
        workflow_slug: "pr-reviewer",
        variant_id: "variant-1",
        revision_id: "rev-1",
        session_id: null,
        execution_id: null,
        input_id: null,
        replayed: false,
        first_message: {content: "Build it.\n\nSetup.", display_content: "Build it."},
    })
    root = createRoot(document.createElement("div"))
    const Probe = () => {
        create = useCreateAgent()
        return null
    }
    await act(async () =>
        root.render(createElement(Provider, {store: createStore()}, createElement(Probe))),
    )
})
afterEach(() => act(() => root.unmount()))

describe("useCreateAgent with a create-only load", () => {
    it("maps the first message of the load", async () => {
        const template = {key: "pr-reviewer", name: "PR reviewer"} as never
        const created = await create({name: "PR reviewer", template})
        expect(load).toHaveBeenCalledWith(expect.objectContaining({template}))
        expect(created).toEqual({
            appId: "agent-1",
            revisionId: "rev-1",
            name: "PR reviewer",
            replayed: false,
            firstMessage: {content: "Build it.\n\nSetup.", displayContent: "Build it."},
        })
    })

    it("names a package from outside the catalog by its slug", async () => {
        const created = await create({
            source: {kind: "github", repo_url: "r", commit: "c", path: "p"},
        })
        expect(created?.name).toBe("pr-reviewer")
    })
})
