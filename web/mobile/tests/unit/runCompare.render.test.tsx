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

// Only HTTP (axios and the Fern evaluations client), the router and the toast are fake: the run, metric and scenario reads, the compare
// rules and the compared views are the real code.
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
// The per-test-case metric rows and the failed step results are read through the Fern evaluations
// client; the same fake server answers them.
const fern = vi.hoisted(() => ({queryMetrics: vi.fn(), queryResults: vi.fn()}))
vi.mock("@agenta/sdk/resources", async (original) => ({
    ...(await original<typeof import("@agenta/sdk/resources")>()),
    getEvaluationsClient: () => fern,
}))
const router = vi.hoisted(() => ({query: {} as Record<string, string>, replace: vi.fn()}))
vi.mock("next/router", () => ({
    useRouter: () => ({
        query: router.query,
        pathname: "/w/[workspace_id]/p/[project_id]/evaluations/results/[evaluation_id]",
        asPath: "/w/ws/p/pr/evaluations/results/run",
        replace: router.replace,
        push: vi.fn(),
        back: vi.fn(),
    }),
}))
const toast = vi.hoisted(() => ({success: vi.fn(), error: vi.fn(), info: vi.fn()}))
vi.mock("@agenta/ui/app-message", () => ({message: toast}))
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))
vi.mock("@/features/nav/AppShell", () => ({
    AppShell: ({children}: {children: ReactNode}) => children,
}))
vi.mock("@/features/nav/NavDrawer", () => ({NavDrawer: () => null}))
vi.mock("@/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
vi.mock("@/components/PageTitle", () => ({PageTitle: () => null}))
vi.mock("@agenta/auth-ui", () => ({
    NotFoundScreen: () => createElement("p", {"data-testid": "not-found"}),
}))
// Counts the loads of the compared overview's module, which keeps its real code.
const compareModule = vi.hoisted(() => ({loads: 0}))
vi.mock("@/features/evaluation-run/compare/overview/CompareOverviewTab", async (original) => {
    compareModule.loads += 1
    return original()
})

// The first test that opens a lazy view compiles it, which can take several seconds.
vi.setConfig({testTimeout: 30_000})

import EvaluationRunPage from "@/pages/w/[workspace_id]/p/[project_id]/evaluations/results/[evaluation_id]"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const SUCCESS = "attributes.ag.data.outputs.success"
const DURATION = "attributes.ag.metrics.duration.cumulative"

/** The app a run called: each run can use its own. */
interface ServedApp {
    id: string
    name: string
    revisionId: string
}
const WORKFLOW_NAMES: Record<string, string> = {
    "app-1": "Capital finder",
    "app-2": "Verbose finder",
    "ev-1": "Exact Match",
}
const DEFAULT_APP: ServedApp = {id: "app-1", name: "Capital finder", revisionId: "rev-1"}

const stepsOf = (app: ServedApp) => [
    {key: "ts", type: "input", references: {testset: {id: "ts-1", slug: "capitals"}}},
    {
        key: "app",
        type: "invocation",
        references: {
            application: {id: app.id, slug: "geo-bot"},
            application_revision: {id: app.revisionId, version: 2},
        },
    },
    {
        key: "ev",
        type: "annotation",
        origin: "auto",
        references: {evaluator: {id: "ev-1", slug: "exact-match"}},
    },
]
const MAPPINGS = [
    {column: {kind: "testset", name: "country"}, step: {key: "ts", path: "data.country"}},
    {column: {kind: "annotation", name: "success"}, step: {key: "ev", path: SUCCESS}},
]
const COUNTRIES: Record<string, string> = {"tc-1": "France", "tc-2": "Japan", "tc-3": "Peru"}

interface Scenario {
    id: string
    testcase: string
    success: boolean
}
interface ServedRun {
    id: string
    name: string
    app: ServedApp
    status: string
    durationMs: number
    createdAt: string
    scenarios: Scenario[]
}

let counter = 0
/** Requests this server has no answer for, to spot a missing fixture. */
const unanswered: string[] = []
let runs: ServedRun[] = []

/** A run on the same test set, app and evaluator; ids are new in each test (the caches keep runs). */
function addRun(
    name: string,
    spec: Partial<Omit<ServedRun, "id" | "name" | "createdAt">> = {},
): string {
    const id = `run-${++counter}`
    const scenarios = (spec.scenarios ?? []).map((scenario) => ({
        ...scenario,
        id: `${id}-${scenario.id}`,
    }))
    // Each run is created one second after the one before it: the last one added is the newest.
    const createdAt = new Date(Date.parse("2026-11-05T19:33:17Z") + counter * 1000).toISOString()
    runs.push({
        id,
        name,
        app: DEFAULT_APP,
        status: "success",
        durationMs: 500,
        createdAt,
        ...spec,
        scenarios,
    })
    return id
}

const runBody = (run: ServedRun) => ({
    id: run.id,
    name: run.name,
    description: null,
    status: run.status,
    created_at: run.createdAt,
    flags: {is_live: false, is_active: false, is_closed: false},
    data: {steps: stepsOf(run.app), mappings: MAPPINGS},
})

const binary = (values: boolean[]) => ({
    type: "binary",
    count: values.length,
    freq: [
        {value: true, count: values.filter(Boolean).length},
        {value: false, count: values.filter((value) => !value).length},
    ],
})

const scenarioOf = (id: string) =>
    runs.flatMap((run) => run.scenarios.map((s) => ({run, s}))).find(({s}) => s.id === id)

/** The fields of the request bodies this server reads. */
interface RequestBody {
    workflow_refs?: {id: string}[]
    workflow_revision_refs?: {id: string}[]
    run?: {ids?: string[]}
    metrics?: {run_ids?: string[]; scenario_ids?: string[] | boolean}
    scenario?: {run_ids?: string[]}
    result?: {scenario_ids?: string[]}
    testcase_ids?: string[]
}

function answer(url: string, body: RequestBody | undefined) {
    if (url.endsWith("/evaluations/runs/query")) {
        const ids: string[] | undefined = body?.run?.ids
        const found = ids ? runs.filter((run) => ids.includes(run.id)) : runs
        return {data: {count: found.length, runs: found.map(runBody), windowing: {next: null}}}
    }
    if (url.endsWith("/evaluations/metrics/query")) {
        if (body?.metrics?.scenario_ids === false) {
            const ids = body.metrics.run_ids ?? []
            const metrics = runs
                .filter((run) => ids.includes(run.id))
                .map((run) => ({
                    id: `m-${run.id}`,
                    run_id: run.id,
                    scenario_id: null,
                    data: {
                        ev: {[SUCCESS]: binary(run.scenarios.map((s) => s.success))},
                        app: {
                            [DURATION]: {
                                type: "numeric/continuous",
                                count: 1,
                                mean: run.durationMs,
                            },
                        },
                    },
                }))
            return {data: {count: metrics.length, metrics}}
        }
        const scenarioIds = body?.metrics?.scenario_ids
        if (scenarioIds === true) {
            // Every per-test-case row of the run, behind the "Passed" count.
            const ids = body?.metrics?.run_ids ?? []
            const metrics = runs
                .filter((run) => ids.includes(run.id))
                .flatMap((run) =>
                    run.scenarios.map((s) => ({
                        id: `m-${s.id}`,
                        run_id: run.id,
                        scenario_id: s.id,
                        data: {ev: {[SUCCESS]: binary([s.success])}},
                    })),
                )
            return {data: {count: metrics.length, metrics}}
        }
        const ids = Array.isArray(scenarioIds) ? scenarioIds : []
        const metrics = ids.flatMap((id) => {
            const found = scenarioOf(id)
            return found
                ? [
                      {
                          id: `m-${id}`,
                          run_id: found.run.id,
                          scenario_id: id,
                          data: {ev: {[SUCCESS]: binary([found.s.success])}},
                      },
                  ]
                : []
        })
        return {data: {count: metrics.length, metrics}}
    }
    if (url.endsWith("/evaluations/scenarios/query")) {
        const run = runs.find((candidate) => candidate.id === body?.scenario?.run_ids?.[0])
        const scenarios = (run?.scenarios ?? []).map((s) => ({
            id: s.id,
            run_id: run?.id,
            status: "success",
            testcase_id: s.testcase,
        }))
        return {data: {count: scenarios.length, scenarios, windowing: {next: null}}}
    }
    if (url.endsWith("/evaluations/results/query")) {
        const ids = body?.result?.scenario_ids ?? []
        const results = ids.flatMap((id) => {
            const found = scenarioOf(id)
            return found
                ? [
                      {
                          id: `r-${id}`,
                          run_id: found.run.id,
                          scenario_id: id,
                          step_key: "ts",
                          status: "success",
                          testcase_id: found.s.testcase,
                      },
                  ]
                : []
        })
        return {data: {count: results.length, results}}
    }
    if (url.endsWith("/testcases/query")) {
        const ids = body?.testcase_ids ?? []
        return {
            data: {
                count: ids.length,
                testcases: ids.map((id) => ({id, data: {country: COUNTRIES[id]}})),
            },
        }
    }
    if (url.endsWith("/workflows/query")) {
        const workflows = (body?.workflow_refs ?? []).flatMap(({id}) => {
            const name = WORKFLOW_NAMES[id]
            return name ? [{id, name, slug: id, flags: {}}] : []
        })
        return {data: {count: workflows.length, workflows}}
    }
    if (url.endsWith("/workflows/revisions/query")) {
        // The run's app revisions, or the latest revision of the evaluator.
        const revisions = body?.workflow_revision_refs
            ? body.workflow_revision_refs.flatMap(({id}) => {
                  const app = runs.find((run) => run.app.revisionId === id)?.app
                  return app ? [{id, workflow_id: app.id, version: 2, flags: {}, data: {}}] : []
              })
            : (body?.workflow_refs ?? []).map(({id}) => ({
                  id: `${id}-latest`,
                  workflow_id: id,
                  version: 1,
                  flags: {},
                  data: {},
              }))
        return {data: {count: revisions.length, workflow_revisions: revisions}}
    }
    unanswered.push(url)
    return {data: {count: 0}}
}

const store = getDefaultStore()
let host: HTMLDivElement
let root: Root

/** The package batches run and metric reads for about 80 ms before it sends them. */
const flush = () =>
    act(async () => {
        for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 100))
    })

/** Waits until `ready` holds: the first load of a lazy view compiles it, which takes seconds. */
async function until(ready: () => boolean, label: string) {
    for (let i = 0; i < 150 && !ready(); i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 100))
        })
    }
    expect(ready(), label).toBe(true)
}

async function open(baseId: string, query: Record<string, string> = {}) {
    router.query = {workspace_id: "ws", project_id: "pr", evaluation_id: baseId, ...query}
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
}

const buttonNamed = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (element) => element.textContent?.trim() === name,
    )
const chips = () =>
    [...host.querySelectorAll('[data-testid="compare-chip"]')].map((chip) => chip.textContent)
/** The Scenarios table's rows. */
const tableRows = () => [...host.querySelectorAll<HTMLElement>("tr[data-row-key]")]
/** The table row of `run` whose test case shows `country`. */
const rowOf = (run: string, country: string) =>
    tableRows().find(
        (row) => row.textContent?.includes(run) && row.textContent.includes(country),
    ) ?? null
/** A binary metric in a Compact row: its icon's name, Pass or Fail. */
const verdictOf = (row: HTMLElement) =>
    row.querySelector('[role="img"]')?.getAttribute("aria-label") ?? null

// The Scenarios table draws only the rows its viewport shows: give jsdom's boxes a size.
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")
const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")
function sizeBoxes() {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {configurable: true, value: 600})
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {configurable: true, value: 1200})
}
const lastReplace = () => router.replace.mock.calls.at(-1)?.[0]
const scenarioMetricReads = () =>
    fern.queryMetrics.mock.calls.filter(
        ([body]) => (body as RequestBody)?.metrics?.scenario_ids === true,
    )
const runLevelMetricReads = () =>
    http.post.mock.calls.filter(
        ([url, body]) =>
            String(url).endsWith("/evaluations/metrics/query") &&
            body?.metrics?.scenario_ids === false,
    )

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
    runs = []
    unanswered.length = 0
    Object.values(http).forEach((fn) => fn.mockReset())
    http.post.mockImplementation(async (url: string, body: RequestBody) => answer(url, body))
    fern.queryMetrics.mockReset()
    fern.queryMetrics.mockImplementation(
        async (body: RequestBody) => answer("/evaluations/metrics/query", body).data,
    )
    fern.queryResults.mockReset()
    fern.queryResults.mockImplementation(
        async (body: RequestBody) => answer("/evaluations/results/query", body).data,
    )
    http.get.mockResolvedValue({data: {}})
    router.replace.mockReset()
    toast.info.mockReset()
    window.matchMedia = ((query: string) => ({
        matches: true,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia
})

afterEach(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight)
    if (offsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth)
    act(() => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
})

describe("compare picker", () => {
    it("Checking a run adds it to ?compare= and keeps the other query values", async () => {
        const base = addRun("Capitals: default")
        const verbose = addRun("Capitals: verbose")
        await open(base, {view: "overview"})

        await act(async () => buttonNamed("Compare")?.click())
        await until(
            () => Boolean(document.querySelector('[aria-label="Capitals: verbose"]')),
            "picker listed",
        )
        expect(document.body.textContent).toContain("Selected: 0/4")
        const checkbox = document.querySelector<HTMLButtonElement>(
            '[role="checkbox"][aria-label="Capitals: verbose"]',
        )
        await act(async () => checkbox?.click())

        expect(lastReplace()).toEqual({
            pathname: "/w/[workspace_id]/p/[project_id]/evaluations/results/[evaluation_id]",
            query: {
                workspace_id: "ws",
                project_id: "pr",
                evaluation_id: base,
                view: "overview",
                compare: verbose,
            },
        })
    })

    it("Search and the status filters narrow the list, with a count per filter", async () => {
        const base = addRun("Capitals: default")
        addRun("Capitals: verbose")
        addRun("Capitals: short", {status: "evaluation_finished_with_errors"})
        addRun("Support tickets", {status: "failure"})
        await open(base)
        await act(async () => buttonNamed("Compare")?.click())
        await until(
            () => Boolean(document.querySelector('[aria-label="Support tickets"]')),
            "picker listed",
        )

        const names = () =>
            [...document.querySelectorAll('[role="checkbox"]')].map((box) =>
                box.getAttribute("aria-label"),
            )
        expect(names()).toEqual(["Capitals: verbose", "Capitals: short", "Support tickets"])
        expect(buttonNamed("Errors (2)")).toBeDefined()

        await act(async () => buttonNamed("Errors (2)")?.click())
        expect(names()).toEqual(["Capitals: short", "Support tickets"])

        const search = document.querySelector<HTMLInputElement>('[aria-label="Search evaluations"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
        await act(async () => {
            setter?.call(search, "CAPITALS")
            search?.dispatchEvent(new Event("input", {bubbles: true}))
        })
        expect(names()).toEqual(["Capitals: short"])

        await act(async () => buttonNamed("Running (0)")?.click())
        expect(document.body.textContent).toContain("No matching evaluations")
    })

    it("A fifth run is not added and a message says why", async () => {
        const base = addRun("Capitals: default")
        const others = ["one", "two", "three", "four", "five"].map((n) => addRun(`Capitals: ${n}`))
        await open(base, {compare: others.slice(0, 4).join(",")})
        await until(() => Boolean(buttonNamed("Compare (4)")), "four runs compared")

        await act(async () => buttonNamed("Compare (4)")?.click())
        await until(
            () => Boolean(document.querySelector('[aria-label="Capitals: five"]')),
            "picker listed",
        )
        expect(document.body.textContent).toContain("Selected: 4/4")
        await act(async () =>
            document
                .querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Capitals: five"]')
                ?.click(),
        )
        expect(router.replace).not.toHaveBeenCalled()
        expect(toast.info).toHaveBeenCalledWith("You can compare up to 4 runs at a time.")
    })
})

describe("compare chips", () => {
    it("Shows each compared run as a chip, and removing one takes it out of ?compare=", async () => {
        const base = addRun("Capitals: default")
        const verbose = addRun("Capitals: verbose")
        const short = addRun("Capitals: short")
        await open(base, {compare: `${verbose},${short}`})
        await until(() => !chips().includes("Loading…"), "compared runs loaded")

        expect(chips()).toEqual(["Capitals: verbose", "Capitals: short"])
        expect(buttonNamed("Compare (2)")).toBeDefined()

        await act(async () =>
            host
                .querySelector<HTMLButtonElement>(
                    '[aria-label="Remove Capitals: verbose from the comparison"]',
                )
                ?.click(),
        )
        expect(lastReplace()?.query).toEqual({
            workspace_id: "ws",
            project_id: "pr",
            evaluation_id: base,
            compare: short,
        })

        await open(base, {compare: short})
        await until(() => chips()[0] === "Capitals: short", "one compared run")
        await act(async () =>
            host
                .querySelector<HTMLButtonElement>(
                    '[aria-label="Remove Capitals: short from the comparison"]',
                )
                ?.click(),
        )
        // The last compared run removed: the parameter goes away.
        expect(lastReplace()?.query).toEqual({
            workspace_id: "ws",
            project_id: "pr",
            evaluation_id: base,
        })
    })

    it("Ignores the base run, repeats and a base run that cannot be compared", async () => {
        const base = addRun("Capitals: default")
        const verbose = addRun("Capitals: verbose")
        await open(base, {compare: `${base},${verbose},${verbose}`})
        await until(() => !chips().includes("Loading…"), "compared run loaded")
        expect(chips()).toEqual(["Capitals: verbose"])

        const running = addRun("Capitals: running", {status: "running"})
        await open(running, {compare: verbose})
        expect(chips()).toEqual([])
        expect(host.textContent).not.toContain("Capitals: verbose")
    })
})

describe("compared overview", () => {
    it("Shows one summary column and one line per run, the change of the newest run, one run-level metric request and one per-test-case request per run", async () => {
        const base = addRun("Capitals: default", {
            durationMs: 261,
            scenarios: [
                {id: "s1", testcase: "tc-1", success: true},
                {id: "s2", testcase: "tc-2", success: true},
            ],
        })
        const verbose = addRun("Capitals: verbose", {
            durationMs: 565,
            scenarios: [
                {id: "s1", testcase: "tc-1", success: true},
                {id: "s2", testcase: "tc-2", success: false},
            ],
        })
        // Added last, so created last: the newest run. The page's run is the oldest.
        const short = addRun("Capitals: short", {
            durationMs: 300,
            scenarios: [
                {id: "s1", testcase: "tc-1", success: true},
                {id: "s2", testcase: "tc-2", success: true},
            ],
        })
        await open(base, {compare: `${verbose},${short}`})
        const summaryCells = (key: string) =>
            [...host.querySelectorAll(`[data-testid="compare-summary-${key}"] td`)].map(
                (td) => td.textContent,
            )
        await until(
            () => summaryCells("passed")[2]?.startsWith("100%") ?? false,
            "compared overview shown with the per-test-case counts",
        )
        expect(compareModule.loads).toBe(1)

        // A poll left over from an earlier test may land here too: count this page's reads.
        const reads = runLevelMetricReads().filter(([, body]) =>
            (body as RequestBody).metrics?.run_ids?.includes(base),
        )
        expect(reads).toHaveLength(1)
        expect((reads[0][1] as RequestBody).metrics?.run_ids).toEqual([base, verbose, short])
        const perTestCase = scenarioMetricReads().flatMap(
            ([body]) => (body as RequestBody).metrics?.run_ids ?? [],
        )
        expect(perTestCase.filter((id) => [base, verbose, short].includes(id)).sort()).toEqual(
            [base, verbose, short].sort(),
        )

        // One column per run in creation order, the newest run and the run before it named.
        const header = [...host.querySelectorAll("table thead th")].map((th) => th.textContent)
        expect(header).toEqual([
            "Summary",
            "Capitals: default",
            "Capitals: verbosebefore",
            "Capitals: shortnewest",
            "Change",
        ])
        const swatches = [...host.querySelectorAll<HTMLElement>("table thead th span[aria-hidden]")]
        expect(swatches.map((swatch) => swatch.style.backgroundColor)).toEqual([
            "var(--data-1)",
            "var(--data-2)",
            "var(--data-3)",
        ])

        expect(summaryCells("passed")).toEqual([
            "100%2 of 2 test cases2 of 2 assertions true",
            "50%1 of 2 test cases1 of 2 assertions true",
            "100%2 of 2 test cases2 of 2 assertions true",
            "+50 points",
        ])
        expect(summaryCells("duration")).toEqual([
            "261 msper case, average",
            "565 msper case, average",
            "300 msper case, average",
            "−265 ms",
        ])
        // No run reports an errors metric, but the per-test-case rows count 0 errors in each.
        expect(summaryCells("errors")).toEqual(["0total", "0total", "0total", "no change"])
        expect(host.textContent).toContain(
            "The change column compares the newest evaluation with the one before it.",
        )

        // One evaluator row; its metric has one line per run and the change as a badge.
        const metric = host.querySelector(
            `[data-testid="evaluator-ev-1"] [data-testid="metric-ev-1:${SUCCESS}"]`,
        )
        expect(host.querySelector('[data-testid="evaluator-ev-1"]')?.textContent).toContain(
            "Exact Match",
        )
        expect(
            [base, verbose, short].map(
                (id) => metric?.querySelector(`[data-testid="line-${id}"]`)?.textContent,
            ),
        ).toEqual([
            "Capitals: default100% 2 of 2",
            "Capitals: verbose50% 1 of 2",
            "Capitals: short100% 2 of 2",
        ])
        expect(metric?.querySelector('[data-testid="compare-change"]')?.textContent).toBe(
            "+50 points",
        )
        // No metric cards.
        expect(host.querySelector('section[aria-label="Exact Match: Success"]')).toBeNull()
    })

    it("Gives each run one place and one color by creation order, whichever run page opens the comparison", async () => {
        const older = addRun("Capitals: older", {
            scenarios: [{id: "s1", testcase: "tc-1", success: false}],
        })
        const newer = addRun("Capitals: newer", {
            scenarios: [{id: "s1", testcase: "tc-1", success: true}],
        })
        const columnsShown = () =>
            [...host.querySelectorAll("table thead th")].map((th) => th.textContent)
        const swatches = () =>
            [...host.querySelectorAll<HTMLElement>("table thead th span[aria-hidden]")].map(
                (swatch) => swatch.style.backgroundColor,
            )
        const lines = () =>
            [
                ...host.querySelectorAll(
                    `[data-testid="metric-ev-1:${SUCCESS}"] [data-testid^="line-"]`,
                ),
            ].map((line) => line.getAttribute("data-testid"))
        const chipColor = () =>
            host.querySelector<HTMLElement>('[data-testid="compare-chip"] span[aria-hidden]')?.style
                .backgroundColor
        const pinColor = () =>
            host.querySelector<SVGElement>('[data-testid="run-chip"] svg')?.style.color

        for (const [page, other] of [
            [newer, older],
            [older, newer],
        ]) {
            await open(page, {compare: other})
            await until(
                () => columnsShown().includes("Capitals: newernewest") && lines().length === 2,
                "compared overview shown",
            )
            // The same columns, colors and line order on both run pages: oldest first.
            expect(columnsShown()).toEqual([
                "Summary",
                "Capitals: olderbefore",
                "Capitals: newernewest",
                "Change",
            ])
            expect(swatches()).toEqual(["var(--data-1)", "var(--data-2)"])
            expect(lines()).toEqual([`line-${older}`, `line-${newer}`])
            // The header chips use the same color for each run as the table.
            expect(pinColor()).toBe(page === older ? "var(--data-1)" : "var(--data-2)")
            expect(chipColor()).toBe(other === older ? "var(--data-1)" : "var(--data-2)")
        }
    })

    it("A run page without ?compare= does not load the compared overview", async () => {
        const base = addRun("Capitals: default")
        addRun("Capitals: verbose")
        const before = compareModule.loads
        await open(base)
        expect(compareModule.loads).toBe(before)
        expect(host.textContent).not.toContain("Field")
    })
})

describe("compared scenarios", () => {
    it("Follows each scenario with the compared run's scenario for the same test case", async () => {
        const base = addRun("Capitals: default", {
            scenarios: [
                {id: "s1", testcase: "tc-1", success: true},
                {id: "s2", testcase: "tc-2", success: true},
                {id: "s3", testcase: "tc-3", success: true},
            ],
        })
        // The compared run lists its scenarios in another order and has none for Peru.
        const verbose = addRun("Capitals: verbose", {
            scenarios: [
                {id: "s2", testcase: "tc-2", success: false},
                {id: "s1", testcase: "tc-1", success: false},
            ],
        })
        sizeBoxes()
        await open(base, {compare: verbose, view: "scenarios"})
        await until(
            () =>
                (host.textContent ?? "").includes("No matching scenario") &&
                !(host.textContent ?? "").includes("Loading…"),
            "compared scenarios shown",
        )

        // Number, status (no word: every scenario succeeded), then the pinned Evaluation column.
        const headers = [...host.querySelectorAll("thead th")].map((th) => th.textContent)
        expect(headers.slice(0, 3)).toEqual(["#", "", "Evaluation"])

        // Each row names its run in the Evaluation column.
        const rows = tableRows()
        expect(rows).toHaveLength(6)
        const summary = rows.map((row) => {
            const text = row.textContent ?? ""
            return [
                row.querySelector("td")?.textContent,
                text.includes("Capitals: verbose") ? "verbose" : "default",
                text.match(/France|Japan|Peru/)?.[0] ?? null,
                verdictOf(row) ?? (text.includes("No matching scenario") ? "none" : null),
            ]
        })
        expect(summary).toEqual([
            ["1", "default", "France", "Pass"],
            ["1", "verbose", "France", "Fail"],
            ["2", "default", "Japan", "Pass"],
            ["2", "verbose", "Japan", "Fail"],
            ["3", "default", "Peru", "Pass"],
            ["3", "verbose", null, "none"],
        ])
    })
})

describe("compared scenarios with no label column", () => {
    it("A compared run's missing scenario says so in the Evaluation column", async () => {
        const base = addRun("Capitals: default", {
            scenarios: [
                {id: "s1", testcase: "tc-1", success: true},
                {id: "s2", testcase: "tc-2", success: true},
            ],
        })
        const verbose = addRun("Capitals: verbose", {
            scenarios: [{id: "s1", testcase: "tc-1", success: false}],
        })
        window.localStorage.setItem(
            `agenta:evaluation-run:scenario-view:${base}`,
            JSON.stringify({label: null}),
        )
        sizeBoxes()
        try {
            await open(base, {compare: verbose, view: "scenarios"})
            await until(
                () =>
                    tableRows().some(
                        (row) =>
                            row.textContent?.includes("Capitals: verbose") &&
                            row.textContent.includes("No matching scenario"),
                    ),
                "missing scenario explained",
            )
        } finally {
            window.localStorage.removeItem(`agenta:evaluation-run:scenario-view:${base}`)
        }
    })
})

describe("compared scenarios without test cases", () => {
    it("Matches rows by position when the scenarios have no test case", async () => {
        const base = addRun("Capitals: default", {
            scenarios: [
                {id: "s1", testcase: "", success: true},
                {id: "s2", testcase: "", success: true},
                {id: "s3", testcase: "", success: true},
            ],
        })
        const verbose = addRun("Capitals: verbose", {
            scenarios: [
                {id: "s1", testcase: "", success: false},
                {id: "s2", testcase: "", success: true},
                {id: "s3", testcase: "", success: false},
            ],
        })
        sizeBoxes()
        await open(base, {compare: verbose, view: "scenarios"})
        await until(() => {
            const text = host.textContent ?? ""
            return text.includes("Capitals: verbose") && !text.includes("Loading…")
        }, "compared scenarios shown")
        await until(
            () => tableRows().filter((row) => verdictOf(row) !== null).length >= 6,
            "compared values shown",
        )

        const verboseValues = tableRows()
            .filter((row) => row.textContent?.includes("Capitals: verbose"))
            .map((row) => verdictOf(row) ?? "none")
        expect(verboseValues).toEqual(["Fail", "Pass", "Fail"])
    })
})

describe("compared scenario drawer", () => {
    it("A compared run's row opens the drawer on that run's scenario, and Next stays in that run", async () => {
        const base = addRun("Capitals: default", {
            scenarios: [
                {id: "s1", testcase: "tc-1", success: true},
                {id: "s2", testcase: "tc-2", success: true},
            ],
        })
        const verbose = addRun("Capitals: verbose", {
            scenarios: [
                {id: "s1", testcase: "tc-1", success: false},
                {id: "s2", testcase: "tc-2", success: false},
            ],
        })
        sizeBoxes()
        await open(base, {compare: verbose, view: "scenarios"})
        await until(() => rowOf("Capitals: verbose", "France") !== null, "compared row shown")

        await act(async () => rowOf("Capitals: verbose", "France")?.click())
        expect(lastReplace()?.query).toEqual({
            workspace_id: "ws",
            project_id: "pr",
            evaluation_id: base,
            compare: verbose,
            view: "scenarios",
            focusScenarioId: `${verbose}-s1`,
            focusRunId: verbose,
        })

        await open(base, {
            compare: verbose,
            view: "scenarios",
            focusScenarioId: `${verbose}-s1`,
            focusRunId: verbose,
        })
        const drawer = () => document.querySelector<HTMLElement>('[role="dialog"]')
        // Text that every drawer version shows for this scenario of the compared run.
        await until(() => {
            const text = drawer()?.textContent ?? ""
            return text.includes("Test case of Capitals: verbose") && text.includes("France")
        }, "drawer shown")
        expect(drawer()?.textContent).toContain("France")
        expect(drawer()?.textContent).toContain("Test case of Capitals: verbose")

        router.replace.mockReset()
        const next = [...(drawer()?.querySelectorAll("button") ?? [])].find(
            (button) =>
                button.getAttribute("aria-label") === "Next" || button.textContent === "Next",
        )
        await act(async () => next?.click())
        expect(lastReplace()?.query).toMatchObject({
            focusScenarioId: `${verbose}-s2`,
            focusRunId: verbose,
        })
    })
})

describe("compared configuration", () => {
    it("Shows one column per run with its test set, application and evaluators", async () => {
        const base = addRun("Capitals: default")
        const verbose = addRun("Capitals: verbose", {
            app: {id: "app-2", name: "Verbose finder", revisionId: "rev-2"},
        })
        await open(base, {compare: verbose, view: "configuration"})
        const column = (name: string) =>
            host.querySelector<HTMLElement>(`section[aria-label="${name}"]`)
        // Each name comes with its own request.
        const shows = (name: string, ...texts: string[]) =>
            texts.every((text) => column(name)?.textContent?.includes(text))
        await until(
            () =>
                shows("Capitals: default", "Capital finder") &&
                shows("Capitals: verbose", "Verbose finder", "Exact Match"),
            "compared configuration shown",
        )

        const sections = (name: string) =>
            [...(column(name)?.querySelectorAll("section h2") ?? [])].map((h) => h.textContent)
        expect(sections("Capitals: default")).toEqual([
            "Capitals: default",
            "Test set",
            "Application",
            "Evaluators",
        ])
        expect(sections("Capitals: verbose")).toEqual([
            "Capitals: verbose",
            "Test set",
            "Application",
            "Evaluators",
        ])
        expect(column("Capitals: default")?.textContent).toContain("Capital finder")
        expect(column("Capitals: default")?.textContent).not.toContain("Verbose finder")
        expect(column("Capitals: verbose")?.textContent).toContain("Verbose finder")
        expect(column("Capitals: verbose")?.textContent).toContain("Exact Match")
        // Each section keeps its own id, so the section headings name the right section.
        expect(host.querySelectorAll(`#config-application-${verbose}`)).toHaveLength(1)
        expect(unanswered).toEqual([])
    })

    it("Marks the fields of a compared run that differ from the base run, and only those", async () => {
        const base = addRun("Capitals: default")
        const verbose = addRun("Capitals: verbose", {
            app: {id: "app-2", name: "Verbose finder", revisionId: "rev-2"},
        })
        await open(base, {compare: verbose, view: "configuration"})
        const column = (name: string) =>
            host.querySelector<HTMLElement>(`section[aria-label="${name}"]`)
        await until(
            () =>
                ["Verbose finder", "Exact Match"].every((text) =>
                    column("Capitals: verbose")?.textContent?.includes(text),
                ),
            "compared configuration shown",
        )
        await until(
            () => (column("Capitals: verbose")?.querySelectorAll("dt").length ?? 0) > 0,
            "rows shown",
        )

        // The row of a field, by its label, in one run's column.
        const row = (name: string, label: string) =>
            [...(column(name)?.querySelectorAll("dt") ?? [])].find((dt) => dt.textContent === label)
                ?.parentElement
        // Another app and another app revision: the one application row (app, variant and
        // version in one chip) differs.
        expect(row("Capitals: verbose", "Application")?.textContent).toContain("Differs")
        expect(row("Capitals: verbose", "Variant")).toBeUndefined()
        // The same test set and the same evaluator: not marked.
        expect(row("Capitals: verbose", "Test set")?.textContent).not.toContain("Differs")
        const card = column("Capitals: verbose")?.querySelector('[data-testid="evaluator-row"]')
        expect(card?.textContent).toContain("Exact Match")
        expect(card?.textContent).not.toContain("Differs")
        // The base run is what the others are compared with: nothing in it is marked.
        expect(column("Capitals: default")?.textContent).not.toContain("Differs")
    })
})
