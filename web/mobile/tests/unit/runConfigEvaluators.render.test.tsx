// @vitest-environment jsdom
import {act, createElement, type ReactNode} from "react"

import {
    activeUserIdAtom,
    navSimplifiedOverrideAtom,
    projectIdAtom,
    sessionAtom,
} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {getDefaultStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

// Only the HTTP layer is fake: the run query, the workflow queries and the section hooks are the
// real package and app code.
const http = vi.hoisted(() => ({
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    get: vi.fn(),
}))
vi.mock("@agenta/shared/api", async (original) => ({
    ...(await original<typeof import("@agenta/shared/api")>()),
    axios: http,
    getAgentaApiUrl: () => "https://agenta.test/api",
}))

const router = vi.hoisted(() => ({query: {} as Record<string, string>, replace: vi.fn()}))
vi.mock("next/router", () => ({
    useRouter: () => ({
        query: router.query,
        pathname: "/w/[workspace_id]/p/[project_id]/evaluations/results/[evaluation_id]",
        asPath: "/w/ws/p/pr/evaluations/results/run",
        replace: router.replace,
        back: vi.fn(),
    }),
}))
vi.mock("@agenta/ui/app-message", () => ({message: {success: vi.fn(), error: vi.fn()}}))
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))
vi.mock("@/features/nav/AppShell", () => ({
    AppShell: ({children}: {children: ReactNode}) => children,
}))
vi.mock("@/features/nav/NavDrawer", () => ({NavDrawer: () => null}))
vi.mock("@/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
vi.mock("@/components/PageTitle", () => ({PageTitle: () => null}))
vi.mock("@agenta/auth-ui", () => ({NotFoundScreen: () => null}))
// The drawer is a separate chunk with its own tests; here it only shows which kind opened.
vi.mock("@/features/revisions/RevisionDrawerHost", () => ({
    RevisionDrawerHost: ({kind}: {kind: string}) =>
        createElement("div", {"data-testid": "drawer"}, kind),
}))

import {EvaluatorsConfigSection} from "@/features/evaluation-run/configuration/EvaluatorsConfigSection"
import type {EvaluatorConfig} from "@/features/evaluation-run/configuration/useEvaluatorConfigs"
import EvaluationRunPage from "@/pages/w/[workspace_id]/p/[project_id]/evaluations/results/[evaluation_id]"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const store = getDefaultStore()
let host: HTMLDivElement
let root: Root
let runCounter = 0

const tick = (ms = 100) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))
const flush = async () => {
    for (let i = 0; i < 10; i++) await tick()
}

const buttons = () => [...host.querySelectorAll("button")]

beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_AGENTA_DEVELOPER_VIEWS", "evaluations")
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    store.set(activeUserIdAtom, "user-1")
    // Developer Mode off: it alone would turn every developer view on.
    store.set(navSimplifiedOverrideAtom, true)
    store.set(projectIdAtom, "pr")
    store.set(sessionAtom, true)
    Object.values(http).forEach((fn) => fn.mockReset())
    router.replace.mockReset()
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllEnvs()
    store.set(sessionAtom, false)
})

const EVALUATOR: EvaluatorConfig = {
    key: "ev-step",
    evaluatorId: "ev-1",
    name: "Exact match",
    typeLabel: null,
    human: false,
    outputs: [
        {name: "success", type: "boolean", required: true},
        {name: "score", type: "number", required: false},
    ],
    description: "Compares the answer with the expected one",
    version: 4,
    latest: false,
    revisionId: "ev-rev-4",
    settings: {correct_answer_key: "capital"},
    snapshot: {parameters: {correct_answer_key: "capital"}},
    pending: false,
    failed: false,
}

async function renderSection(
    evaluators: EvaluatorConfig[],
    props: Partial<Parameters<typeof EvaluatorsConfigSection>[0]> = {},
) {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    await act(async () => {
        root.render(
            createElement(
                QueryClientProvider,
                {client},
                createElement(EvaluatorsConfigSection, {evaluators, ...props}),
            ),
        )
    })
    return client
}

const rows = () => [...host.querySelectorAll('[data-testid="evaluator-row"]')]
const toggleOf = (row: Element) => row.querySelector("button[aria-expanded]") as HTMLButtonElement
const buttonNamed = (text: string) =>
    buttons().find((button) => button.textContent?.trim() === text) as HTMLButtonElement
const typeSearch = async (value: string) => {
    const input = host.querySelector("input") as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    await act(async () => {
        setValue?.call(input, value)
        input.dispatchEvent(new Event("input", {bubbles: true}))
    })
}

const BENCH = (index: number): EvaluatorConfig => ({
    ...EVALUATOR,
    key: `bench-${index}`,
    evaluatorId: `bench-${index}`,
    name: `Bench check: rule-${index}`,
    description: null,
    version: 1,
    settings: null,
    outputs: [
        {name: "score", type: "number", required: true},
        {name: "passed", type: "boolean", required: true},
        {name: "reason", type: "string", required: true},
    ],
})

describe("evaluators section", () => {
    it("One evaluator is one closed row with its name, what it returns and its version", async () => {
        router.query = {}
        await renderSection([EVALUATOR])
        expect(rows()).toHaveLength(1)
        const row = rows()[0]
        expect(row.textContent).toContain("Exact match")
        expect(row.textContent).toContain("success, score")
        expect(row.textContent).toContain("v4")
        expect(toggleOf(row).getAttribute("aria-expanded")).toBe("false")
        // A closed row shows no detail.
        expect(row.textContent).not.toContain("correct_answer_key")
        expect(host.textContent).toContain("1 evaluator")
    })

    it("A click on the row opens its detail in place with the fields, and a second click closes it", async () => {
        await renderSection([EVALUATOR])
        await act(async () => toggleOf(rows()[0]).click())
        const row = rows()[0]
        expect(toggleOf(row).getAttribute("aria-expanded")).toBe("true")
        expect(row.textContent).toContain("Compares the answer with the expected one")
        expect(row.textContent).toContain("correct_answer_key")
        const cells = [...row.querySelectorAll('[role="table"] [role="row"]')].map((line) =>
            [...line.querySelectorAll('[role="cell"]')].map((cell) => cell.textContent),
        )
        expect(cells.slice(1)).toEqual([
            ["success", "boolean", "Yes"],
            ["score", "number", "No"],
        ])
        await act(async () => toggleOf(rows()[0]).click())
        expect(rows()[0].textContent).not.toContain("correct_answer_key")
    })

    it("The JSON view shows the stored data with Copy", async () => {
        await renderSection([EVALUATOR])
        await act(async () => toggleOf(rows()[0]).click())
        await act(async () => buttonNamed("JSON").click())
        const json = host.querySelector('[data-testid="config-json"]')
        expect(json?.textContent).toContain('"correct_answer_key": "capital"')
        expect(buttonNamed("Copy")).toBeDefined()
        expect(host.querySelector('[role="table"] [role="table"]')).toBeNull()
    })

    it("Many evaluators: the summary counts them, Expand all opens every row and Collapse all closes them", async () => {
        const human = {
            ...BENCH(3),
            key: "human",
            evaluatorId: "human",
            name: "Reviewer verdict",
            human: true,
            typeLabel: "Custom feedback",
        }
        await renderSection([BENCH(1), BENCH(2), human])
        expect(host.textContent).toContain("3 evaluators · 2 automatic and 1 human · all v1")
        expect(rows()[2].textContent).toContain("Custom feedback")
        await act(async () => buttonNamed("Expand all").click())
        expect(rows().every((row) => toggleOf(row).getAttribute("aria-expanded") === "true")).toBe(
            true,
        )
        await act(async () => buttonNamed("Collapse all").click())
        expect(rows().every((row) => toggleOf(row).getAttribute("aria-expanded") === "false")).toBe(
            true,
        )
    })

    it("Search keeps the matching rows; a search with no match says so", async () => {
        await renderSection([BENCH(1), BENCH(2), {...EVALUATOR, key: "exact"}])
        await typeSearch("exact")
        expect(rows().map((row) => row.textContent)).toEqual([
            expect.stringContaining("Exact match"),
        ])
        expect(host.textContent).toContain("1 of 3 evaluators")
        await typeSearch("tone")
        expect(rows()).toHaveLength(0)
        expect(host.textContent).toContain(
            "No evaluator matches “tone”. Clear the search to see all 3.",
        )
    })

    it("Compare mode marks the row that differs", async () => {
        await renderSection([BENCH(1), BENCH(2)], {
            diff: {evaluators: {"bench-2": true}, missing: false},
        })
        expect(rows().map((row) => row.getAttribute("data-differs"))).toEqual([null, "true"])
        expect(rows()[1].textContent).toContain("Differs")
        expect(rows()[0].textContent).not.toContain("Differs")
    })

    it("A run without evaluators says so and offers Add evaluator", async () => {
        const onAdd = vi.fn()
        await renderSection([], {onAdd})
        expect(host.textContent).toContain("No evaluator reference found for this run.")
        await act(async () => buttonNamed("Add evaluator").click())
        expect(onAdd).toHaveBeenCalled()
    })

    it("A loading evaluator is a row-shaped placeholder", async () => {
        await renderSection([{...EVALUATOR, pending: true}])
        expect(rows()).toHaveLength(0)
        expect(host.querySelector('[role="row"][aria-hidden="true"]')).not.toBeNull()
        expect(host.querySelector('[data-slot="skeleton"], .animate-pulse')).not.toBeNull()
    })

    it("A failed evaluator keeps its name, says so and offers Try again", async () => {
        await renderSection([{...EVALUATOR, failed: true}])
        const row = host.querySelector('[data-testid="evaluator-row-failed"]')
        expect(row?.textContent).toContain("Exact match")
        expect(row?.textContent).toContain("Could not load this evaluator.")
        expect(buttonNamed("Try again")).toBeDefined()
    })
})

/** A run with an evaluator step, and the workflow reads that answer for it. */
function serveRunWithEvaluator(options: {
    revisionReference: boolean
    workflowsFail?: boolean
    revisionDeleted?: boolean
}) {
    const id = `run-${++runCounter}`
    const run = {
        id,
        name: "Capitals check",
        status: "evaluation_finished",
        flags: {is_live: false, is_active: false, is_closed: false},
        data: {
            steps: [
                {
                    key: "ev-step",
                    type: "annotation",
                    origin: "auto",
                    references: {
                        evaluator: {id: "ev-1", slug: "exact-match"},
                        ...(options.revisionReference
                            ? {evaluator_revision: {id: "ev-rev-4", version: 4}}
                            : {}),
                    },
                },
            ],
        },
    }
    const revision = {
        id: "ev-rev-4",
        version: 4,
        workflow_id: "ev-1",
        flags: {is_evaluator: true},
        data: {
            uri: "agenta:builtin:auto_exact_match:v0",
            parameters: {correct_answer_key: "capital"},
            schemas: {
                outputs: {
                    type: "object",
                    properties: {success: {type: "boolean"}, score: {type: "number"}},
                    required: ["success"],
                },
            },
        },
    }
    http.post.mockImplementation(async (url: string) => {
        if (url.endsWith("/evaluations/runs/query")) return {data: {count: 1, runs: [run]}}
        if (url.endsWith("/evaluations/metrics/query")) return {data: {count: 0, metrics: []}}
        if (options.workflowsFail && url.includes("/workflows/")) {
            throw new Error("internal-detail-secret")
        }
        if (url.endsWith("/workflows/query")) {
            return {
                data: {
                    count: 1,
                    workflows: [
                        {id: "ev-1", name: "Exact match", description: "Compares the answer"},
                    ],
                },
            }
        }
        if (url.endsWith("/workflows/revisions/query")) {
            return {data: {count: 1, workflow_revisions: options.revisionDeleted ? [] : [revision]}}
        }
        return {data: {}}
    })
    http.get.mockImplementation(async (url: string) => {
        if (url.includes("/workflows/revisions/")) {
            if (options.revisionDeleted) return {data: {count: 0}}
            return {data: {count: 1, workflow_revision: revision}}
        }
        return {data: {}}
    })
    router.query = {
        workspace_id: "ws",
        project_id: "pr",
        evaluation_id: id,
        view: "configuration",
    }
}

async function mountPage() {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    store.set(queryClientAtom, client)
    await act(async () => {
        root.render(
            createElement(
                Provider,
                {store},
                createElement(QueryClientProvider, {client}, createElement(EvaluationRunPage)),
            ),
        )
    })
    await flush()
    for (let i = 0; i < 30 && !host.querySelector('[aria-label="Run summary"]'); i++) await tick()
    await flush()
}

describe("evaluators on the Configuration tab", () => {
    it("The row says what the revision the run used returns, and its type", async () => {
        serveRunWithEvaluator({revisionReference: true})
        await mountPage()
        const row = host.querySelector('[data-testid="evaluator-row"]')
        expect(row?.textContent).toContain("success, score")
        expect(row?.textContent).toContain("v4")
        // No template catalog in this test, so the type is the URI key.
        expect(row?.textContent).toContain("auto_exact_match")
    })

    it("An evaluator without a revision reference shows Latest and sends no PATCH", async () => {
        serveRunWithEvaluator({revisionReference: false})
        await mountPage()
        const row = host.querySelector('[data-testid="evaluator-row"]')
        expect(row?.textContent).toContain("Exact match")
        expect(row?.textContent).toContain("Latest")
        expect(row?.textContent).not.toContain("v4")
        expect(http.patch).not.toHaveBeenCalled()
        expect(http.put).not.toHaveBeenCalled()
        expect(http.delete).not.toHaveBeenCalled()
        expect(
            http.post.mock.calls
                .map((call) => String(call[0]))
                .filter((url) => !url.endsWith("/query")),
        ).toEqual([])
    })

    it("The Open evaluator button opens the evaluator revision drawer", async () => {
        serveRunWithEvaluator({revisionReference: true})
        await mountPage()
        const open = host.querySelector('button[aria-label="Open evaluator"]') as HTMLButtonElement
        await act(async () => open.click())
        expect(router.replace).toHaveBeenCalledWith(
            expect.objectContaining({query: expect.objectContaining({revisionId: "ev-rev-4"})}),
            undefined,
            {shallow: true},
        )
        // With the id in the URL, the page mounts the drawer for an evaluator revision.
        router.query = {...router.query, revisionId: "ev-rev-4"}
        await act(async () => {
            root.render(
                createElement(
                    Provider,
                    {store},
                    createElement(
                        QueryClientProvider,
                        {client: store.get(queryClientAtom)},
                        createElement(EvaluationRunPage),
                    ),
                ),
            )
        })
        await flush()
        expect(host.querySelector('[data-testid="drawer"]')?.textContent).toBe("evaluator")
    })

    it.each([
        ["the revision the run names", true],
        ["the latest revision", false],
    ])("A failed read of %s: Try again reads it again", async (_, revisionReference) => {
        const options = {revisionReference, workflowsFail: true}
        serveRunWithEvaluator(options)
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
        await mountPage()
        expect(host.textContent).toContain("Could not load this evaluator.")
        options.workflowsFail = false
        await act(async () => buttonNamed("Try again").click())
        await flush()
        expect(host.querySelector('[data-testid="evaluator-row-failed"]')).toBeNull()
        expect(rows()[0]?.textContent).toContain("Exact match")
        logged.mockRestore()
    })

    it("An evaluator load error says it could not load, without the raw error", async () => {
        serveRunWithEvaluator({revisionReference: true, workflowsFail: true})
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
        await mountPage()
        expect(host.textContent).toContain("Could not load this evaluator.")
        expect(host.textContent).not.toContain("internal-detail-secret")
        logged.mockRestore()
    })

    it("A referenced revision that no longer exists says it could not load", async () => {
        serveRunWithEvaluator({revisionReference: true, revisionDeleted: true})
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
        await mountPage()
        expect(host.textContent).toContain("Could not load this evaluator.")
        logged.mockRestore()
    })
})
