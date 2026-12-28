// @vitest-environment jsdom
import {act} from "react"

import type {SearchGroup} from "@agenta/navigation-ui/sidebar"
import {activeUserIdAtom} from "@agenta/shared/state"
import {createStore, Provider, type PrimitiveAtom} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {betaAtom, reads} = vi.hoisted(() => ({
    betaAtom: {current: null as PrimitiveAtom<boolean> | null},
    reads: {prompts: 0, evaluators: 0},
}))

vi.mock("@agenta/shared/state", async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>()
    const {atom: makeAtom} = await import("jotai")
    betaAtom.current = makeAtom(false)
    return {...original, betaDeveloperModeActiveAtom: betaAtom.current}
})
vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>()
    const {atom: makeAtom} = await import("jotai")
    const app = {id: "app-1", name: "Capital finder"}
    const judge = {id: "ev-1", name: "Capital judge", flags: {}}
    return {
        ...original,
        agentWorkflowsListQueryStateAtom: makeAtom({data: [], isPending: false}),
        promptWorkflowsListQueryStateAtom: makeAtom(() => {
            reads.prompts += 1
            return {data: [app], isPending: false, isError: false, error: null}
        }),
        nonArchivedEvaluatorsAtom: makeAtom(() => {
            reads.evaluators += 1
            return [judge]
        }),
    }
})
vi.mock("@/features/settings/settingsTabs", () => ({
    AVAILABLE_SETTINGS_TABS: [],
    useMobileSettingsAccess: () => ({}),
}))

import {useEverythingGroups} from "@/features/search/useEverythingGroups"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const P = "/w/ws-1/p/proj-1"

describe("the search for everything in beta developer mode", () => {
    let root: Root
    let host: HTMLDivElement
    let store: ReturnType<typeof createStore>
    let groups: SearchGroup[] = []

    const Probe = ({on, word}: {on: boolean; word: string}) => {
        groups = useEverythingGroups(P, word, on)
        return null
    }
    const render = (beta: boolean, on: boolean, word: string) => {
        store.set(betaAtom.current!, beta)
        act(() =>
            root.render(
                <Provider store={store}>
                    <Probe on={on} word={word} />
                </Provider>,
            ),
        )
        const byKey = Object.fromEntries(groups.map((group) => [group.key, group.entries]))
        return {keys: groups.map((group) => group.key), byKey}
    }

    beforeEach(() => {
        host = document.createElement("div")
        root = createRoot(host)
        store = createStore()
        store.set(activeUserIdAtom, "u1")
        reads.prompts = 0
        reads.evaluators = 0
    })
    afterEach(() => act(() => root.unmount()))

    it("finds developer pages, prompt apps and evaluators", () => {
        const {byKey} = render(true, true, "capital")
        expect(byKey.prompts.map((entry) => [entry.label, entry.href])).toEqual([
            ["Capital finder", `${P}/apps/app-1/playground`],
        ])
        expect(byKey.evaluators.map((entry) => [entry.label, entry.href])).toEqual([
            ["Capital judge", `${P}/evaluators?tab=automatic`],
        ])
        const pages = render(true, true, "evaluation").byKey.pages.map((entry) => entry.label)
        expect(pages).toEqual(["Go to Evaluation runs"])
        const all = render(true, true, "").byKey.pages.map((entry) => entry.label)
        expect(all).toEqual(
            expect.arrayContaining([
                "Go to Prompts",
                "Go to Test sets",
                "Go to Evaluators",
                "Go to Evaluation runs",
                "Go to Annotation queues",
                "Go to Observability",
            ]),
        )
    })

    it("loads the prompt apps and evaluators only for a word in the open search", () => {
        render(true, false, "capital")
        render(true, true, "")
        expect(reads).toEqual({prompts: 0, evaluators: 0})
    })

    it("without beta developer mode it lists no developer page, prompt app or evaluator", () => {
        const {keys, byKey} = render(false, true, "")
        expect(keys).toEqual(["agents", "prompts", "evaluators", "pages", "create"])
        expect(byKey.pages.map((entry) => entry.label)).toEqual([
            "Go to Home",
            "Go to Builder",
            "Go to Agents",
            "Go to Sessions",
            "Go to Automations",
            "Go to Skills",
            "Go to Templates",
            "Go to Settings",
        ])
        render(false, true, "capital")
        expect(reads).toEqual({prompts: 0, evaluators: 0})
    })
})
