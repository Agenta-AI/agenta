/** @vitest-environment jsdom */
// An evaluator chip opens the evaluator playground, which loads a revision id. A span reference
// carries the evaluator's own id, so the link must use the span's evaluator revision, or the
// evaluator's latest revision, and never the evaluator id.
import {act} from "react"

import {atom, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, expect, it, vi} from "vitest"

import TraceReferences from "../../src/traceDrawer/TraceReferences"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({
    references: [] as Record<string, unknown>[],
    // Evaluator id -> its latest revision id, as the latest-revision query returns it.
    latest: {} as Record<string, string>,
}))

vi.mock("@agenta/observability/traceDrawer", () => ({
    linksAndReferencesAtom: atom(() => ({references: state.references})),
    traceDrawerProjectURLAtom: atom("/w/ws-1/p/project-1"),
    useEvaluatorNavigation: () => ({
        buildEvaluatorTarget: (evaluator: {id?: string}) =>
            evaluator?.id
                ? {href: `/w/ws-1/p/project-1/evaluators/playground?revisions=${evaluator.id}`}
                : null,
    }),
}))
vi.mock("@agenta/entities/workflow", () => {
    // One atom per id, as an atom family keeps it: a new atom each render re-renders forever.
    const family = new Map<string, ReturnType<typeof atom>>()
    return {
        workflowLatestRevisionQueryAtomFamily: (workflowId: string) => {
            if (!family.has(workflowId)) {
                family.set(
                    workflowId,
                    atom(() => {
                        const id = state.latest[workflowId]
                        return {data: id ? {id} : undefined}
                    }),
                )
            }
            return family.get(workflowId)!
        },
    }
})
vi.mock("@agenta/shared/state", () => ({projectIdAtom: atom("project-1")}))
vi.mock("@agenta/i18n", () => ({useT: () => (key: string) => key}))
vi.mock("@agenta/i18n/catalogs/observabilityUi.traceDrawer", () => ({default: {}}))
vi.mock("../../src/traceDrawer/referenceSlots", () => {
    const Empty = () => null
    return {
        getTraceDrawerReferences: () => ({
            ApplicationReferenceLabel: Empty,
            EnvironmentReferenceLabel: Empty,
            TestsetTag: Empty,
            VariantReferenceLabel: Empty,
            EvaluatorReferenceLabel: ({
                evaluatorId,
                href,
            }: {
                evaluatorId?: string
                href?: string
            }) => (
                <a data-testid="evaluator-chip" data-evaluator={evaluatorId} href={href}>
                    {evaluatorId}
                </a>
            ),
        }),
    }
})

let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
    if (root) act(() => root!.unmount())
    host?.remove()
    state.references = []
    state.latest = {}
})

const renderChips = () => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    // A fresh store per test, so no atom keeps a value from an earlier test.
    act(() =>
        root!.render(
            <Provider>
                <TraceReferences />
            </Provider>,
        ),
    )
    return [...host.querySelectorAll<HTMLAnchorElement>('[data-testid="evaluator-chip"]')]
}

const PLAYGROUND = "/w/ws-1/p/project-1/evaluators/playground?revisions="

it("opens the evaluator's latest revision when the span names only the evaluator", () => {
    state.references = [{key: "evaluator", id: "evaluator-1", slug: "tone"}]
    state.latest = {"evaluator-1": "revision-latest-1"}

    const [chip] = renderChips()

    expect(chip.getAttribute("href")).toBe(`${PLAYGROUND}revision-latest-1`)
})

it("opens the span's evaluator revision when the span names one", () => {
    state.references = [
        {key: "evaluator", id: "evaluator-1", slug: "tone"},
        {key: "evaluator_revision", id: "revision-7", version: 7},
    ]
    state.latest = {"evaluator-1": "revision-latest-1"}

    const [chip] = renderChips()

    expect(chip.getAttribute("href")).toBe(`${PLAYGROUND}revision-7`)
})

it("has no link while the latest revision is not known", () => {
    state.references = [{key: "evaluator", id: "evaluator-1", slug: "tone"}]

    const [chip] = renderChips()

    expect(chip.getAttribute("href")).toBeNull()
})

it("opens each evaluator's latest revision when the span names several evaluators", () => {
    state.references = [
        {key: "evaluator", id: "evaluator-1", slug: "tone"},
        {key: "evaluator", id: "evaluator-2", slug: "length"},
        {key: "evaluator_revision", id: "revision-7", version: 7},
    ]
    state.latest = {"evaluator-1": "revision-latest-1", "evaluator-2": "revision-latest-2"}

    const hrefs = renderChips().map((chip) => chip.getAttribute("href"))

    expect(hrefs).toEqual([`${PLAYGROUND}revision-latest-1`, `${PLAYGROUND}revision-latest-2`])
})
