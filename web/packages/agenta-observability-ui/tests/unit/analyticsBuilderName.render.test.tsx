// @vitest-environment jsdom
/**
 * The Analytics name lookup: the agent list leaves out the Builder, so the Builder's id reads as
 * "Builder" when its artifact has no name, never as "Unknown agent".
 */
import {act} from "react"

import {createStore, Provider, type PrimitiveAtom} from "jotai"
import {createRoot} from "react-dom/client"
import {describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const atoms = vi.hoisted(() => ({
    names: null as unknown,
    builderId: null as unknown,
}))

vi.mock("@agenta/observability/analytics", async (importOriginal) => {
    const {atom: makeAtom} = await import("jotai")
    atoms.names = makeAtom<Record<string, string | null>>({})
    return {
        ...(await importOriginal<typeof import("@agenta/observability/analytics")>()),
        analyticsAgentNamesAtomFamily: () => atoms.names,
    }
})
vi.mock("@agenta/entities/workflow", async () => {
    const {atom: makeAtom} = await import("jotai")
    atoms.builderId = makeAtom<string | null>(null)
    return {builderAgentWorkflowIdAtom: atoms.builderId}
})

const {useAgentNames} = await import("../../src/analytics/useAnalyticsData")

const namesAtom = atoms.names as PrimitiveAtom<Record<string, string | null>>
const builderIdAtom = atoms.builderId as PrimitiveAtom<string | null>

const lookup = async (names: Record<string, string | null>, builderId: string | null) => {
    const store = createStore()
    store.set(namesAtom, names)
    store.set(builderIdAtom, builderId)
    let result: (id: string) => string = () => ""
    const Probe = () => {
        result = useAgentNames(Object.keys(names))
        return null
    }
    const root = createRoot(document.createElement("div"))
    await act(async () =>
        root.render(
            <Provider store={store}>
                <Probe />
            </Provider>,
        ),
    )
    await act(async () => root.unmount())
    return result
}

describe("the Analytics agent names", () => {
    it("names the Builder when its artifact has no name", async () => {
        const name = await lookup({"builder-wf": null, other: null}, "builder-wf")
        expect(name("builder-wf")).toBe("Builder")
        expect(name("other")).toBe("Unknown agent")
    })

    it("keeps a resolved name, the Builder's included", async () => {
        const name = await lookup(
            {"builder-wf": "Project builder", a1: "Support bot"},
            "builder-wf",
        )
        expect(name("builder-wf")).toBe("Project builder")
        expect(name("a1")).toBe("Support bot")
    })

    it("reads an unknown id as Unknown agent before the Builder's id loads", async () => {
        expect((await lookup({"builder-wf": null}, null))("builder-wf")).toBe("Unknown agent")
    })
})
