// @vitest-environment jsdom
import {act, createElement, type ReactNode} from "react"

import {annotationFormController, annotationSessionController} from "@agenta/annotation"
import type {RunHeader} from "@agenta/entities/evaluationRun"
import {setUserAtoms} from "@agenta/entities/shared"
import {workflowQueryAtomFamily} from "@agenta/entities/workflow"
import {closeTraceDrawerAtom} from "@agenta/observability/traceDrawer"
import {projectIdAtom, sessionAtom, userAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {atom, getDefaultStore, Provider, useAtomValue} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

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

const evaluationsClient = vi.hoisted(() => ({
    addSteps: vi.fn(),
    editRun: vi.fn(),
    openRun: vi.fn(),
}))
vi.mock("@agenta/sdk/resources", async (original) => ({
    ...(await original<typeof import("@agenta/sdk/resources")>()),
    getEvaluationsClient: () => evaluationsClient,
}))

const router = vi.hoisted(() => ({query: {} as Record<string, string>, replace: vi.fn()}))
vi.mock("next/router", () => ({
    useRouter: () => ({
        query: router.query,
        pathname: "/w/[workspace_id]/p/[project_id]/evaluations/results/[evaluation_id]",
        replace: router.replace,
    }),
}))
vi.mock("@/features/developer/developerViewAccess", () => ({
    useDeveloperViewEnabled: (viewId: string) => viewId === "testsets",
}))

const permissions = vi.hoisted(() => ({
    allowed: new Set(["edit_annotations", "edit_evaluation_runs", "edit_testsets"]),
}))
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermission: (_projectId: string, action: string) => permissions.allowed.has(action),
}))

const expected = vi.hoisted(() => ({key: null as string | null}))
vi.mock("@/features/evaluation-run/focus/useExpectedColumn", () => ({
    useExpectedColumn: () => expected.key,
}))

// The panel is its own chunk in the app; here it loads when the drawer module loads, and draws
// from the first render after that.
vi.mock("next/dynamic", async () => {
    const {createElement: create, useEffect, useState} = await import("react")
    return {
        default: (loader: () => Promise<unknown>) => {
            const loading = loader().then(
                (module) => ((module as {default?: unknown}).default ?? module) as never,
            )
            let Loaded: ((props: object) => ReactNode) | null = null
            void loading.then((component) => {
                Loaded = component
            })
            return (props: object) => {
                const [Component, setComponent] = useState(() => Loaded)
                useEffect(() => {
                    if (!Component) void loading.then((component) => setComponent(() => component))
                }, [Component])
                return Component ? create(Component, props) : null
            }
        },
    }
})

const session = vi.hoisted(() => ({onSaved: vi.fn()}))
vi.mock("@/features/evaluation-run/focus/useRunAnnotationSession", async () => {
    const {useEffect} = await import("react")
    const {useSetAtom} = await import("jotai")
    const {annotationSessionController: controller} = await import("@agenta/annotation")
    return {
        // The run opens in the session as the real hook does; nothing is read again after a save.
        useRunAnnotationSession: (runId: string) => {
            const openRun = useSetAtom(controller.actions.openRun)
            useEffect(() => {
                openRun({runId})
            }, [runId, openRun])
            return {isOpen: true, onSaved: session.onSaved}
        },
    }
})

const submission = vi.hoisted(() => ({submit: vi.fn()}))
vi.mock("@/features/annotations/useSubmitAnnotations", () => ({
    useSubmitAnnotations: () => ({
        submit: submission.submit,
        canSubmit: true,
        isSubmitting: false,
        isCompleted: false,
        hasPendingChanges: false,
        label: "Annotate",
    }),
}))

// The shared form is the queue's (its own tests cover it): here it lists the evaluators the
// session shows, with the panel's section actions.
vi.mock("@/features/annotations/AnnotationFormPanel", () => ({
    AnnotationFormPanel: ({sectionActions}: {sectionActions?: (slug: string) => ReactNode}) => {
        const refs = useAtomValue(annotationSessionController.selectors.evaluatorStepRefs())
        return createElement(
            "div",
            {"data-testid": "annotation-form"},
            createElement("div", null, "form header"),
            ...refs.map((ref) =>
                createElement(
                    "div",
                    {key: ref.slug, "data-testid": `form-${ref.slug}`},
                    ref.slug,
                    sectionActions?.(ref.slug ?? ""),
                ),
            ),
        )
    },
}))

vi.mock("@/features/observability/annotate/useHumanEvaluators", () => ({
    useHumanEvaluators: () => ({
        evaluators: [
            {id: "wf-reviewer", slug: "reviewer-feedback", name: "Reviewer feedback"},
            {id: "wf-tone", slug: "tone-review", name: "Tone review"},
        ],
        isLoading: false,
        isError: false,
        retry: () => undefined,
    }),
}))

import {ScenarioFocusSheet} from "@/features/evaluation-run/focus/ScenarioFocusSheet"
import {savedReviewsAtom} from "@/features/evaluation-run/focus/useJudgeReviews"

import {answerRequest, newServerState, type ScenarioServerState} from "./runScenariosFixtures"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const store = getDefaultStore()
let host: HTMLDivElement
let root: Root
let counter = 0
let state: ScenarioServerState
let client: QueryClient
/** The page as elements; a fresh copy renders again after the address changes. */
let build: () => ReturnType<typeof createElement> = () => createElement("div")
/** The reviews the annotation query returns. */
let storedReviews: Record<string, unknown>[] = []
/** True: creating an annotation fails. */
let failCreate = false
const posts: {url: string; body: Record<string, unknown>}[] = []

const settle = (ms = 1000) =>
    act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
    })

const header = (closed = false): RunHeader => ({
    name: "Capitals check",
    description: null,
    status: "evaluation_finished",
    kind: "auto",
    flags: {isLive: false, isClosed: closed, isActive: false},
    createdAt: null,
    updatedAt: null,
    createdById: null,
})

/**
 * The fixture run made automatic (its app step has origin `auto` and a trace per scenario), on
 * version 7 of its test set, with a judge whose result has a trace and a span; `human` adds the
 * human evaluator "reviewer-feedback", with the value `good` true on sc-1 when `humanValue`.
 * `judgeSpan: false` drops the span id of the judge's results, as a run made with the SDK has.
 */
/** The judge result traces as the API stores them on a step result: UUIDs with dashes. */
const UUID_JUDGE_TRACE: Record<string, string> = {
    "sc-1": "74470ec0-7ae5-46fe-b85e-184a5046c8ea",
    "sc-2": "74470ec0-7ae5-46fe-b85e-184a5046c8eb",
}
/** The same id as a saved review's link gives it back: 32 hex characters. */
const hexTrace = (traceId: string) => traceId.replace(/-/g, "")

const run =
    ({human = false, humanValue = false, judgeSpan = true, uuidJudge = false} = {}) =>
    (
        runId: string,
        serverState: ScenarioServerState,
        url: string,
        body?: Record<string, unknown>,
    ) => {
        const answer = answerRequest(runId, serverState, url, body)
        if (url.endsWith("/evaluations/runs/query")) {
            const data = answer.data?.runs?.[0].data as {
                steps: Record<string, unknown>[]
                mappings: Record<string, unknown>[]
            }
            data.steps[0].references = {
                testset: {id: "ts-1", slug: "capitals"},
                testset_revision: {id: "tsr-7", version: 7},
            }
            data.steps[1].origin = "auto"
            data.mappings.push({
                column: {kind: "invocation", name: "answer"},
                step: {key: "app", path: "attributes.ag.data.outputs"},
            })
            if (human) {
                data.steps.push({
                    key: "app.reviewer-feedback",
                    type: "annotation",
                    origin: "human",
                    references: {evaluator: {id: "wf-reviewer", slug: "reviewer-feedback"}},
                })
                data.mappings.push({
                    column: {kind: "annotation", name: "good"},
                    // The path a human step maps (the metric row keeps the attributes.ag. key).
                    step: {key: "app.reviewer-feedback", path: "data.outputs.good"},
                })
            }
        }
        if (url.endsWith("/evaluations/results/query")) {
            const results = (answer.data?.results ?? []) as Record<string, unknown>[]
            for (const result of [...results]) {
                const id = result.scenario_id as string
                results.push({...result, step_key: "app", trace_id: `${id}-app-trace`})
                results.push({
                    ...result,
                    step_key: "ev",
                    trace_id: uuidJudge ? UUID_JUDGE_TRACE[id] : `${id}-ev-trace`,
                    span_id: judgeSpan ? `${id}-ev-span` : null,
                })
            }
        }
        if (url.endsWith("/testcases/query")) {
            for (const testcase of (answer.data?.testcases ?? []) as Record<string, unknown>[]) {
                testcase.set_id = "ts-1"
            }
        }
        if (url.endsWith("/evaluations/metrics/query") && humanValue) {
            for (const metric of (answer.data?.metrics ?? []) as {
                scenario_id: string
                data: Record<string, Record<string, unknown>>
            }[]) {
                if (metric.scenario_id !== "sc-1") continue
                metric.data["app.reviewer-feedback"] = {
                    "attributes.ag.data.outputs.good": {
                        type: "binary",
                        count: 1,
                        freq: [{value: true, count: 1}],
                    },
                }
            }
        }
        return answer
    }

async function mount({
    answer = run(),
    closed = false,
    patch = {},
}: {
    answer?: ReturnType<typeof run>
    closed?: boolean
    patch?: Partial<ScenarioServerState>
} = {}) {
    const runId = `run-${++counter}`
    state = newServerState({failing: ["sc-1"], ...patch})
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>) => {
        posts.push({url, body})
        if (url.endsWith("/spans/query")) {
            // Reviews are found by their inbound link to a judge result's trace, as the API
            // filters a partial link: the trace id alone.
            const links = ((
                body.filtering as {conditions: {field: string; value: unknown}[]}
            ).conditions.find((condition) => condition.field === "links")?.value ?? []) as Record<
                string,
                string
            >[]
            const found = storedReviews.filter((stored) => {
                const link = (stored.links as {invocation: {trace_id: string}}).invocation
                // The API compares trace ids as UUIDs, whichever form each side was written in.
                return links.some(
                    (item) =>
                        Object.keys(item).join() === "trace_id" &&
                        hexTrace(item.trace_id) === hexTrace(link.trace_id),
                )
            })
            return {data: {spans: found.map((stored) => ({trace_id: stored.trace_id}))}}
        }
        if (url.endsWith("/simple/traces/query")) {
            const ids = ((body.links as {trace_id: string}[] | undefined) ?? []).map(
                (link) => link.trace_id,
            )
            const found = storedReviews.filter((stored) => ids.includes(stored.trace_id as string))
            return {data: {count: found.length, traces: found}}
        }
        if (url.endsWith("/simple/traces/")) {
            if (failCreate) throw new Error("Request failed with status code 500")
            const trace = (body as {trace: Record<string, unknown>}).trace
            return {data: {count: 1, trace: {...trace, trace_id: "new", span_id: "new"}}}
        }
        if (url.endsWith("/testsets/revisions/commit")) {
            return {data: {testset_revision: {id: "tsr-8", version: 8}}}
        }
        return answer(runId, state, url, body)
    })
    client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    store.set(queryClientAtom, client)
    store.set(savedReviewsAtom, {})
    router.query = {
        workspace_id: "ws",
        project_id: "pr",
        focusScenarioId: "sc-1",
        focusRunId: runId,
        tab: "scenarios",
    }
    build = () =>
        createElement(
            Provider,
            {store},
            createElement(
                QueryClientProvider,
                {client},
                createElement(ScenarioFocusSheet, {runId, header: header(closed), poll: false}),
            ),
        )
    await act(async () => root.render(build()))
    await settle()
    await settle()
    return runId
}

const dialog = () => document.body.querySelector('[role="dialog"]') as HTMLElement
const panel = () =>
    document.body.querySelector('aside[aria-label="Annotate"]') as HTMLElement | null
const section = (label: string) =>
    document.body.querySelector(`[aria-label="${label}"]`) as HTMLElement
const buttons = () => [...document.body.querySelectorAll<HTMLElement>("button")]
const buttonNamed = (name: string) =>
    buttons().find(
        (button) => button.textContent === name || button.getAttribute("aria-label") === name,
    ) as HTMLElement
const press = async (name: string) => {
    await act(async () => {
        buttonNamed(name).click()
    })
    await settle()
}
const openTab = (name: string) =>
    act(async () => {
        const tab = [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find(
            (candidate) => candidate.textContent === name,
        ) as HTMLElement
        tab.dispatchEvent(new MouseEvent("mousedown", {bubbles: true, button: 0}))
    })
const typeInto = (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
    act(async () => {
        const proto = Object.getPrototypeOf(input)
        Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value)
        input.dispatchEvent(new Event("input", {bubbles: true}))
    })
const creates = () => posts.filter(({url}) => url.endsWith("/simple/traces/"))

/** A stored review of the judge on sc-1. */
const review = (verdict: "agree" | "disagree", author: string) => ({
    trace_id: `review-${author}`,
    span_id: `review-${author}-span`,
    data: {outputs: {success: verdict === "agree" ? false : true}},
    references: {evaluator: {id: "ev-1", slug: "exact-match"}},
    links: {invocation: {trace_id: "sc-1-ev-trace", span_id: "sc-1-ev-span"}},
    origin: "human",
    meta: {name: "Exact Match", verdict},
    created_by_id: author,
    created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
})

beforeAll(async () => {
    // The panel's chunk is ready before the first click, as after the app has loaded it once.
    await import("@/features/evaluation-run/focus/ScenarioFocusAnnotatePanel")
    // The evaluator editor's chunk too: a load still running when the file ends fails the run.
    await import("@/features/evaluators/create/EvaluatorEditorDrawer")
})

beforeEach(() => {
    vi.useFakeTimers()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    store.set(projectIdAtom, "pr")
    store.set(sessionAtom, true)
    store.set(userAtom, {id: "u-me"} as never)
    setUserAtoms({
        membersAtom: atom([{user: {id: "u-dana", username: "Dana"}}]),
        currentUserAtom: atom({id: "u-me", username: "Sam"}),
    })
    Object.values(http).forEach((fn) => fn.mockReset())
    evaluationsClient.addSteps.mockReset().mockResolvedValue({
        run: {id: "run", name: "Capitals check", data: {steps: [], mappings: []}},
    })
    evaluationsClient.editRun.mockReset().mockResolvedValue({run: {id: "run"}})
    evaluationsClient.openRun.mockReset().mockResolvedValue({run: {id: "run"}})
    submission.submit.mockReset()
    session.onSaved.mockReset()
    permissions.allowed = new Set(["edit_annotations", "edit_evaluation_runs", "edit_testsets"])
    expected.key = null
    storedReviews = []
    failCreate = false
    posts.length = 0
    store.set(closeTraceDrawerAtom)
    // The app traces hold the output "Paris"; the trace API is read with fetch.
    const appTrace = (traceId: string) => ({
        trace_id: traceId,
        spans: {
            root: {
                trace_id: traceId,
                span_id: "root",
                span_type: "agent",
                span_name: "root",
                start_time: "2026-11-19T19:21:00.000Z",
                end_time: "2026-11-19T19:21:01.000Z",
                attributes: {ag: {data: {inputs: {}, outputs: "Paris"}}},
            },
        },
    })
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input)
        const ids = state.ids.map((id) => `${id}-app-trace`)
        const body = url.includes("/traces/query")
            ? {count: ids.length, traces: ids.map(appTrace)}
            : {count: 1, trace: appTrace(url.match(/\/traces\/([^/?]+)/)?.[1] ?? "")}
        return new Response(JSON.stringify(body), {headers: {"content-type": "application/json"}})
    })
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    window.localStorage.clear()
})

describe("Annotate panel in the test case drawer", () => {
    it("Without edit_annotations there is no Annotate button, and the marks stay", async () => {
        permissions.allowed.delete("edit_annotations")
        storedReviews = [review("disagree", "u-me")]
        await mount()
        expect(buttonNamed("Annotate")).toBeUndefined()
        await openTab("Results")
        await settle()
        expect(section("Evaluators").textContent).toContain("Disagreed")
    })

    it("Annotate opens the panel with its three parts and an empty Annotations part", async () => {
        await mount()
        await press("Annotate")
        await settle()
        const aside = panel() as HTMLElement
        expect(aside).not.toBeNull()
        expect(aside.textContent).toContain("No annotations yet")
        expect(aside.textContent).toContain("Pick a human evaluator to annotate this test case.")
        expect(section("Evaluator results").textContent).toContain("0 of 1 failed reviewed")
        expect(section("Test case").textContent).toContain(", version 7")
        expect(dialog().className).toContain("1100px")
        await press("Close annotations")
        expect(panel()).toBeNull()
    })

    it("The picker marks the run's evaluators and a checkbox acts at once", async () => {
        await mount({answer: run({human: true})})
        await press("Annotate")
        expect(document.querySelector('[data-testid="form-reviewer-feedback"]')).not.toBeNull()
        await press("Add evaluator")
        const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="evaluator-row"]')]
        expect(rows.map((row) => row.textContent)).toEqual([
            "Reviewer feedbackIn this run",
            "Tone reviewMetric",
        ])
        await act(async () => {
            rows[0].querySelector<HTMLElement>("button")?.click()
        })
        expect(document.querySelector('[data-testid="form-reviewer-feedback"]')).toBeNull()
        await act(async () => {
            rows[0].querySelector<HTMLElement>("button")?.click()
        })
        expect(document.querySelector('[data-testid="form-reviewer-feedback"]')).not.toBeNull()
    })

    it("Without edit_evaluation_runs the picker lists only the run's evaluators", async () => {
        permissions.allowed.delete("edit_evaluation_runs")
        await mount({answer: run({human: true})})
        await press("Annotate")
        await press("Add evaluator")
        const rows = document.querySelectorAll('[data-testid="evaluator-row"]')
        expect([...rows].map((row) => row.textContent)).toEqual(["Reviewer feedbackIn this run"])
    })

    it("A new evaluator is added to the run on Save, before anything is saved", async () => {
        await mount()
        client.setQueryData(["workflows", "latestRevision", "wf-tone", "pr"], {
            id: "rev-tone",
            workflow_id: "wf-tone",
            workflow_variant_id: "var-tone",
            data: {schemas: {outputs: {type: "object", properties: {tone: {type: "string"}}}}},
        })
        await press("Annotate")
        await press("Add evaluator")
        const tone = [...document.querySelectorAll<HTMLElement>('[data-testid="evaluator-row"]')][1]
        await act(async () => {
            tone.querySelector<HTMLElement>("button")?.click()
        })
        expect(document.querySelector('[data-testid="form-tone-review"]')).not.toBeNull()
        expect(panel()?.textContent).toContain(
            "New in this run. The other test cases show it empty until someone fills it.",
        )
        const order: string[] = []
        evaluationsClient.addSteps.mockImplementation(async () => {
            order.push("steps")
            return {run: {id: "run", name: "Capitals check", data: {steps: [], mappings: []}}}
        })
        await press("Agree")
        const base = http.post.getMockImplementation()
        http.post.mockImplementation(async (url: string, body: Record<string, unknown>) => {
            if (url.endsWith("/simple/traces/")) order.push("review")
            return base?.(url, body)
        })
        await press("Save")
        expect(evaluationsClient.addSteps).toHaveBeenCalledWith(
            {
                evaluation_id: expect.any(String),
                steps: [
                    {
                        key: "app.tone-review",
                        type: "annotation",
                        origin: "human",
                        references: {},
                        inputs: [{key: "ts"}, {key: "app"}],
                    },
                ],
            },
            {queryParams: {project_id: "pr"}},
        )
        // The route adds steps only: the evaluator's columns follow in a run edit.
        expect(evaluationsClient.editRun).toHaveBeenCalledWith(
            {
                run_id: expect.any(String),
                run: expect.objectContaining({
                    data: {
                        steps: [],
                        mappings: [
                            {
                                column: {kind: "evaluator", name: "tone-review.tone"},
                                step: {key: "app.tone-review", path: "data.outputs.tone"},
                            },
                        ],
                    },
                }),
            },
            {queryParams: {project_id: "pr"}},
        )
        expect(order).toEqual(["steps", "review"])
    })

    it("A test case with no app output asks to run the invocation first", async () => {
        const noApp: ReturnType<typeof run> = (runId, serverState, url, body) => {
            const answer = run()(runId, serverState, url, body)
            if (url.endsWith("/evaluations/results/query")) {
                const results = (answer.data?.results ?? []) as Record<string, unknown>[]
                answer.data!.results = results.filter(
                    (result) => result.step_key !== "app",
                ) as never
            }
            return answer
        }
        await mount({answer: noApp})
        await press("Annotate")
        expect(panel()?.textContent).toContain(
            "Run the invocation to generate output before annotating.",
        )
        expect(buttonNamed("Add evaluator")).toBeUndefined()
    })

    it("Disagree opens the corrected value and a note, and Save stores one review", async () => {
        await mount()
        await press("Annotate")
        expect(buttonNamed("Save").hasAttribute("disabled")).toBe(true)
        await press("Disagree")
        const reviews = section("Evaluator results")
        expect(reviews.textContent).toContain("1 of 1 failed reviewed")
        expect(reviews.textContent).toContain("Corrected value")
        expect(reviews.textContent).toContain("success")
        expect(reviews.textContent).toContain("Note")
        await typeInto(reviews.querySelector("textarea") as HTMLTextAreaElement, "Too strict.")
        expect(panel()?.textContent).toContain("1 change to this test case")
        await press("Save")
        expect(creates()).toHaveLength(1)
        const trace = creates()[0].body.trace as Record<string, unknown>
        expect(trace.meta).toEqual({name: "Exact Match", verdict: "disagree", note: "Too strict."})
        expect(trace.origin).toBe("human")
        // The judge's outputs in their own shape (the mapping's path), the note left alone.
        expect(trace.data).toEqual({outputs: {success: false}})
        expect(trace.links).toEqual({
            invocation: {trace_id: "sc-1-ev-trace", span_id: "sc-1-ev-span"},
        })
        expect((trace.references as Record<string, unknown>).testset_revision).toEqual({
            id: "tsr-7",
        })
        expect(evaluationsClient.addSteps).not.toHaveBeenCalled()
        expect(submission.submit).not.toHaveBeenCalled()
    })

    it("A saved review whose link reads back as 32 hex characters loads, and a new answer updates it", async () => {
        // The step result stores the judge trace as a UUID; the review's link comes back as hex.
        storedReviews = [
            {
                ...review("disagree", "u-me"),
                links: {
                    invocation: {trace_id: hexTrace(UUID_JUDGE_TRACE["sc-1"]), span_id: "root"},
                },
            },
        ]
        http.patch.mockImplementation(async (url: string, body: Record<string, unknown>) => {
            posts.push({url, body})
            return {data: {count: 1, trace: {...storedReviews[0], meta: {verdict: "agree"}}}}
        })
        await mount({answer: run({uuidJudge: true})})
        await press("Annotate")
        await settle()
        const reviews = section("Evaluator results")
        expect(reviews.textContent).toContain("1 of 1 failed reviewed")
        expect(reviews.textContent).toContain("Corrected value")
        await press("Agree")
        await press("Save")
        expect(creates()).toHaveLength(0)
        expect(http.patch).toHaveBeenCalledTimes(1)
        expect(http.patch.mock.calls[0][0]).toContain("/simple/traces/review-u-me")
    })

    it("A review saved a moment ago stays in the panel, and a new answer updates it", async () => {
        // The API stores a review after it answers: the read right after the save still has none.
        http.patch.mockImplementation(async (url: string, body: Record<string, unknown>) => {
            posts.push({url, body})
            const trace = (body as {annotation: Record<string, unknown>}).annotation
            return {data: {count: 1, trace: {...trace, trace_id: "new", span_id: "new"}}}
        })
        await mount()
        await press("Annotate")
        await press("Disagree")
        await press("Save")
        await settle()
        expect(creates()).toHaveLength(1)
        const reviews = section("Evaluator results")
        expect(reviews.textContent).toContain("1 of 1 failed reviewed")
        expect(reviews.textContent).toContain("Corrected value")
        expect(buttonNamed("Save").hasAttribute("disabled")).toBe(true)
        await press("Agree")
        await press("Save")
        expect(creates()).toHaveLength(1)
        expect(http.patch).toHaveBeenCalledTimes(1)
        expect(http.patch.mock.calls[0][0]).toContain("/simple/traces/new")
    })

    it("A saved review stays through a read that misses it, and the run's reviews read again", async () => {
        await mount()
        const runKey = ["evaluationRun", "judgeReviews", "run", "pr", "run"]
        client.setQueryData(runKey, [])
        await press("Annotate")
        await press("Disagree")
        await press("Save")
        await settle()
        expect(creates()).toHaveLength(1)
        expect(client.getQueryState(runKey)?.isInvalidated).toBe(true)
        // The test case's reviews are read again (the API has not stored the review yet), as on
        // a return to this test case: the saved review stays, so the next answer updates it.
        await act(async () => {
            await client.refetchQueries({queryKey: ["evaluationRun", "judgeReviews", "scenario"]})
        })
        await settle()
        expect(section("Evaluator results").textContent).toContain("1 of 1 failed reviewed")
        // The saved review is kept under this project only.
        expect(Object.keys(store.get(savedReviewsAtom))).toEqual([expect.stringMatching(/^pr\|/)])
    })

    it("A judge result with no span id is reviewable; Save links the root span of its trace", async () => {
        await mount({answer: run({judgeSpan: false})})
        await press("Annotate")
        const reviews = section("Evaluator results")
        // The evaluator's name as the Results tab writes it, not its slug.
        expect(reviews.textContent).toContain("Exact Match")
        expect(reviews.textContent).not.toContain("exact-match")
        expect(reviews.textContent).not.toContain("You cannot review this result")
        expect(buttonNamed("Agree").hasAttribute("disabled")).toBe(false)
        await press("Agree")
        expect(reviews.textContent).toContain("1 of 1 failed reviewed")
        await press("Save")
        expect(creates()).toHaveLength(1)
        const trace = creates()[0].body.trace as Record<string, unknown>
        // The trace API gives the judge's trace one span, "root", with no parent.
        expect(trace.links).toEqual({invocation: {trace_id: "sc-1-ev-trace", span_id: "root"}})
    })

    it("A review draft stops Next; Discard moves on and leaves nothing on the next test case", async () => {
        await mount({patch: {failing: ["sc-1", "sc-2"]}})
        await press("Annotate")
        await press("Disagree")
        expect(panel()?.textContent).toContain("1 change to this test case")
        const moves = router.replace.mock.calls.length
        await press("Next")
        expect(document.body.textContent).toContain("You have unsaved changes")
        expect(router.replace.mock.calls.length).toBe(moves)
        await press("Discard changes")
        const target = router.replace.mock.calls.at(-1)?.[0] as {query: Record<string, string>}
        expect(target.query.focusScenarioId).toBe("sc-2")
        router.query = target.query
        await act(async () => root.render(build()))
        await settle()
        // The panel stays open on the next test case.
        expect(dialog().textContent).toContain("Test case #2")
        expect(section("Evaluator results").textContent).toContain("0 of 1 failed reviewed")
        expect(section("Evaluator results").textContent).not.toContain("Corrected value")
        expect(buttonNamed("Save").hasAttribute("disabled")).toBe(true)
        expect(creates()).toHaveLength(0)
    })

    it("A failed save says so with Try again and keeps the change", async () => {
        failCreate = true
        await mount()
        await press("Annotate")
        await press("Agree")
        await press("Save")
        expect(panel()?.textContent).toContain("Couldn't save the annotations")
        expect(panel()?.textContent).toContain("1 change to this test case")
        failCreate = false
        await act(async () => {
            ;[...(panel() as HTMLElement).querySelectorAll("button")]
                .find((button) => button.textContent === "Try again")
                ?.click()
        })
        await settle()
        expect(creates()).toHaveLength(2)
        expect(panel()?.textContent).not.toContain("Couldn't save the annotations")
    })

    it("Human values show on their own line and in their group, apart from Passed", async () => {
        await mount({answer: run({human: true, humanValue: true})})
        const header = dialog().querySelector('[data-slot="sheet-header"]') as HTMLElement
        expect(header.textContent).toContain("0 of 1")
        expect(header.textContent).toContain("1 human annotation")
        expect(header.textContent).toContain("Good")
        await openTab("Results")
        const human = section("Human annotations")
        expect(human.textContent).toContain("Not counted in Passed")
        expect(human.textContent).toContain("Human")
    })

    it("An empty human evaluator reads No value yet and opens the panel", async () => {
        await mount({answer: run({human: true})})
        await openTab("Results")
        expect(section("Human annotations").textContent).toContain("No value yet")
        await press("No value yet")
        expect(panel()).not.toBeNull()
    })

    it("The own mark opens the panel at that judge; others' reviews show as a count", async () => {
        storedReviews = [review("disagree", "u-me"), review("agree", "u-dana")]
        await mount()
        await openTab("Results")
        await settle()
        const row = section("Evaluators")
        expect(row.textContent).toContain("Disagreed")
        expect(row.textContent).toContain("2 reviews")
        await press("Disagreed")
        expect(panel()).not.toBeNull()
        const focused = document.querySelector('[data-testid^="review-"]') as HTMLElement
        expect(focused.className).toContain("bg-selected")
        // The own review loads into the panel.
        expect(section("Evaluator results").textContent).toContain("Corrected value")
    })

    it("Edit fields edits the test case in place, and Save to test set makes a version", async () => {
        await mount()
        await press("Annotate")
        await press("Edit fields")
        const input = dialog().querySelector(
            'textarea[aria-label="country"]',
        ) as HTMLTextAreaElement
        await typeInto(input, "Paris")
        const part = section("Test case")
        expect(part.textContent).toContain("1 field edited: country")
        expect(part.textContent).toContain("Not saved yet. Goes to a new version of")
        expect(section("Inputs").textContent).toContain("Edited")
        // The test case change is not one of the panel's Save.
        expect(buttonNamed("Save").hasAttribute("disabled")).toBe(true)
        await press("Save to test set")
        const commit = posts.find(({url}) => url.endsWith("/testsets/revisions/commit"))
        expect(commit?.body).toMatchObject({
            testset_revision: {
                testset_id: "ts-1",
                revision_id: "tsr-7",
                delta: {rows: {replace: [{id: "tc-sc-1", data: {country: "Paris"}}]}},
            },
        })
        expect(part.textContent).toContain("as version 8.")
        expect(part.textContent).toContain("The next run can use it.")
        expect(part.textContent).toContain("This run keeps version 7. Its scores do not change.")
        expect(part.textContent).toContain("Open test set")
        // Its id changed in the new version: it is not edited again from this drawer.
        expect(buttonNamed("Edit fields").hasAttribute("disabled")).toBe(true)
    })

    it("A second Save to test set starts from the version the first one made", async () => {
        await mount()
        await press("Annotate")
        await press("Edit fields")
        await typeInto(
            dialog().querySelector('textarea[aria-label="country"]') as HTMLTextAreaElement,
            "Paris",
        )
        await press("Save to test set")
        await press("Next")
        const target = router.replace.mock.calls.at(-1)?.[0] as {query: Record<string, string>}
        router.query = target.query
        await act(async () => root.render(build()))
        await settle()
        expect(dialog().textContent).toContain("Test case #2")
        await press("Edit fields")
        await typeInto(
            dialog().querySelector('textarea[aria-label="country"]') as HTMLTextAreaElement,
            "Tokyo",
        )
        await press("Save to test set")
        const commits = posts.filter(({url}) => url.endsWith("/testsets/revisions/commit"))
        expect(
            commits.map(({body}) => (body.testset_revision as {revision_id: string}).revision_id),
        ).toEqual(["tsr-7", "tsr-8"])
    })

    it("A scenario on a test case saved from another scenario is not edited again", async () => {
        await mount({patch: {testcaseIds: {"sc-2": "tc-sc-1"}}})
        await press("Annotate")
        await press("Edit fields")
        await typeInto(
            dialog().querySelector('textarea[aria-label="country"]') as HTMLTextAreaElement,
            "Paris",
        )
        await press("Save to test set")
        await press("Next")
        const target = router.replace.mock.calls.at(-1)?.[0] as {query: Record<string, string>}
        router.query = target.query
        await act(async () => root.render(build()))
        await settle()
        expect(dialog().textContent).toContain("Test case #2")
        // The first save gave the test case a new id: a second save would name the old one.
        expect(section("Test case").textContent).toContain("as version 8.")
        expect(buttonNamed("Edit fields").hasAttribute("disabled")).toBe(true)
        expect(posts.filter(({url}) => url.endsWith("/testsets/revisions/commit"))).toHaveLength(1)
    })

    it("Use as reference writes the output to the expected column, with Undo", async () => {
        expected.key = "reference_output"
        await mount()
        await press("Annotate")
        expect(section("Test case").textContent).toContain(
            "Writes it to the column reference_output",
        )
        await press("Use as reference")
        const output = section("Output")
        expect(output.textContent).toContain("Reference")
        expect(output.textContent).toContain("Undo")
        expect(section("Test case").textContent).toContain("Not saved yet.")
        await press("Undo")
        expect(section("Output").textContent).toContain("Use as reference")
    })

    it("Unsaved test case changes stop Next and Close until the user picks", async () => {
        await mount()
        await press("Annotate")
        await press("Edit fields")
        await typeInto(
            dialog().querySelector('textarea[aria-label="country"]') as HTMLTextAreaElement,
            "Paris",
        )
        await press("Next")
        expect(document.body.textContent).toContain("You have unsaved changes")
        await press("Keep editing")
        expect(router.query.focusScenarioId).toBe("sc-1")
        await press("Close annotations")
        expect(document.body.textContent).toContain("You have unsaved changes")
        await press("Keep editing")
        expect(panel()).not.toBeNull()
        await press("Next")
        await press("Discard changes")
        expect(router.replace).toHaveBeenCalled()
        const target = router.replace.mock.calls.at(-1)?.[0] as {query: Record<string, string>}
        expect(target.query.focusScenarioId).toBe("sc-2")
    })

    /** Adds "Tone review" to the form from the picker and types a value in it. */
    const typeInAddedEvaluator = async () => {
        client.setQueryData(["workflows", "latestRevision", "wf-tone", "pr"], {
            id: "rev-tone",
            workflow_id: "wf-tone",
            workflow_variant_id: "var-tone",
            data: {schemas: {outputs: {type: "object", properties: {tone: {type: "string"}}}}},
        })
        await press("Annotate")
        await press("Add evaluator")
        const tone = [...document.querySelectorAll<HTMLElement>('[data-testid="evaluator-row"]')][1]
        await act(async () => {
            tone.querySelector<HTMLElement>("button")?.click()
        })
        await settle()
        // The shared form is mocked here: the value goes in as the form's own field would put it.
        await act(async () => {
            store.set(annotationFormController.actions.updateMetric, {
                scenarioId: "sc-1",
                slug: "tone-review",
                fieldKey: "tone",
                value: "Warm",
            })
        })
        await settle()
        expect(panel()?.textContent).toContain("1 change to this test case")
    }
    const nextTarget = () =>
        (router.replace.mock.calls.at(-1)?.[0] as {query: Record<string, string>} | undefined)
            ?.query.focusScenarioId

    const firstSaveSendsTypedValue = async (revisionLoaded: boolean) => {
        // After the steps are added, the run reads back with the new human step, which names
        // the evaluator by revision; that revision then loads on its own request.
        let stepAdded = false
        const base = run()
        const withTone: typeof base = (runId, serverState, url, body) => {
            if (url.endsWith("/workflows/revisions/query")) {
                return {
                    data: {
                        count: 1,
                        workflow_revisions: [
                            {
                                id: "rev-tone",
                                workflow_id: "wf-tone",
                                workflow_variant_id: "var-tone",
                                slug: "tone-review",
                                version: 1,
                                data: {
                                    schemas: {
                                        outputs: {
                                            type: "object",
                                            properties: {tone: {type: "string"}},
                                        },
                                    },
                                },
                            },
                        ],
                    },
                } as unknown as ReturnType<typeof base>
            }
            const answer = base(runId, serverState, url, body)
            if (stepAdded && url.endsWith("/evaluations/runs/query")) {
                const data = answer.data?.runs?.[0].data as {steps: Record<string, unknown>[]}
                data.steps.push({
                    key: "app.tone-review",
                    type: "annotation",
                    origin: "human",
                    references: {
                        evaluator: {id: "wf-tone"},
                        evaluator_variant: {id: "var-tone"},
                        evaluator_revision: {id: "rev-tone"},
                    },
                    inputs: [{key: "ts"}, {key: "app"}],
                })
            }
            return answer
        }
        await mount({answer: withTone})
        evaluationsClient.addSteps.mockImplementation(async () => {
            stepAdded = true
            return {run: {id: "run", name: "Capitals check", data: {steps: [], mappings: []}}}
        })
        // What the form would submit at the moment of the save.
        const sent: number[] = []
        submission.submit.mockImplementation(async () => {
            sent.push(store.get(annotationFormController.selectors.pendingChangeCount("sc-1")))
        })
        await typeInAddedEvaluator()
        // The revision may be in the cache already (the picker read it), so nothing to wait for:
        // the run's new step then reaches the form a tick after the run query refetches.
        const keep = revisionLoaded
            ? store.sub(workflowQueryAtomFamily("rev-tone"), () => {})
            : null
        if (keep) await settle()
        await press("Save")
        keep?.()
        expect(evaluationsClient.addSteps).toHaveBeenCalled()
        expect(submission.submit).toHaveBeenCalledTimes(1)
        expect(sent).toEqual([1])
    }

    it("The first save of a picked evaluator sends its typed value", async () => {
        await firstSaveSendsTypedValue(false)
    })

    it("The first save sends the typed value when the evaluator's revision is already loaded", async () => {
        await firstSaveSendsTypedValue(true)
    })

    it("A value typed in an added evaluator stops Next; Keep editing stays", async () => {
        await mount()
        await typeInAddedEvaluator()
        const moves = router.replace.mock.calls.length
        await press("Next")
        expect(document.body.textContent).toContain("You have unsaved changes")
        expect(document.body.textContent).toContain("Save them before you go on, or discard them.")
        await press("Keep editing")
        expect(router.replace.mock.calls.length).toBe(moves)
        expect(panel()?.textContent).toContain("1 change to this test case")
        expect(submission.submit).not.toHaveBeenCalled()
    })

    it("Save in the warning saves the drafts, then moves on", async () => {
        await mount()
        await typeInAddedEvaluator()
        await press("Agree")
        await press("Next")
        const save = [
            ...document.body.querySelectorAll<HTMLElement>('[role="alertdialog"] button'),
        ].find((button) => button.textContent === "Save") as HTMLElement
        await act(async () => {
            save.click()
        })
        await settle()
        expect(evaluationsClient.addSteps).toHaveBeenCalled()
        expect(submission.submit).toHaveBeenCalledTimes(1)
        expect(creates()).toHaveLength(1)
        expect(nextTarget()).toBe("sc-2")
    })

    it("A failed save in the warning stays on the test case and shows the save error", async () => {
        failCreate = true
        await mount()
        await press("Annotate")
        await press("Agree")
        await press("Close annotations")
        const save = [
            ...document.body.querySelectorAll<HTMLElement>('[role="alertdialog"] button'),
        ].find((button) => button.textContent === "Save") as HTMLElement
        await act(async () => {
            save.click()
        })
        await settle()
        expect(panel()?.textContent).toContain("Couldn't save the annotations")
        expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    })

    it("A tab close or reload warns while there is unsaved work, and not before", async () => {
        const closeTab = () => {
            const event = new Event("beforeunload", {cancelable: true})
            window.dispatchEvent(event)
            return event.defaultPrevented
        }
        await mount()
        expect(closeTab()).toBe(false)
        await typeInAddedEvaluator()
        expect(closeTab()).toBe(true)
        await press("Next")
        await press("Discard changes")
        expect(closeTab()).toBe(false)
    })

    it("Discard in the warning moves on without a save", async () => {
        await mount()
        await typeInAddedEvaluator()
        await press("Next")
        await press("Discard changes")
        expect(nextTarget()).toBe("sc-2")
        expect(submission.submit).not.toHaveBeenCalled()
        expect(evaluationsClient.addSteps).not.toHaveBeenCalled()
        expect(store.get(annotationFormController.selectors.pendingChangeCount("sc-1"))).toBe(0)
    })

    it("At lg the edge between the content and the panel drags, with the arrow keys too", async () => {
        // A wide screen: the panel sits beside the content in a split pane 1100px wide.
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(min-width: 1024px)",
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        }))
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                disconnect() {}
            },
        )
        const rect = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(() => ({width: 1100, left: 0, right: 1100}) as DOMRect)
        try {
            await mount()
            // Closed panel: no edge to drag.
            expect(dialog().querySelector('[role="separator"]')).toBeNull()
            await press("Annotate")
            const edge = dialog().querySelector<HTMLElement>('[role="separator"]')
            expect(edge?.getAttribute("aria-label")).toBe("Resize panes")
            expect(edge?.getAttribute("aria-orientation")).toBe("vertical")
            expect(edge?.tabIndex).toBe(0)
            expect(edge?.getAttribute("aria-valuenow")).toBe("380")
            expect(edge?.getAttribute("aria-valuemin")).toBe("320")
            expect(edge?.getAttribute("aria-valuemax")).toBe("560")
            const pane = () =>
                dialog().querySelector<HTMLElement>('[data-slot="split-pane-pane"]')?.style
                    .flexBasis
            expect(pane()).toBe("380px")
            expect(panel()).not.toBeNull()
            // The panel is on the end side: ArrowLeft moves the edge left and widens it.
            await act(async () => {
                edge?.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowLeft", bubbles: true}))
            })
            expect(pane()).toBe("396px")
            await act(async () => {
                edge?.dispatchEvent(new KeyboardEvent("keydown", {key: "End", bubbles: true}))
            })
            expect(pane()).toBe("560px")
            await act(async () => {
                edge?.dispatchEvent(new KeyboardEvent("keydown", {key: "Home", bubbles: true}))
            })
            expect(pane()).toBe("320px")
            // The width is kept per browser: the next drawer opens at the last width.
            expect(window.localStorage.getItem("agenta:evaluation-run:annotate-panel-width")).toBe(
                "320",
            )
        } finally {
            rect.mockRestore()
        }
    })

    it("At lg the panel opens at the width kept from the last drag", async () => {
        window.localStorage.setItem("agenta:evaluation-run:annotate-panel-width", "450")
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(min-width: 1024px)",
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        }))
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                disconnect() {}
            },
        )
        const rect = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(() => ({width: 1100, left: 0, right: 1100}) as DOMRect)
        try {
            await mount()
            await press("Annotate")
            expect(
                dialog().querySelector<HTMLElement>('[data-slot="split-pane-pane"]')?.style
                    .flexBasis,
            ).toBe("450px")
        } finally {
            rect.mockRestore()
        }
    })

    it("Turning the screen across lg keeps the panel and its unsaved values", async () => {
        // A tablet turned from portrait to landscape: the panel moves beside the content.
        let wide = false
        const listeners = new Set<(event: {matches: boolean}) => void>()
        vi.stubGlobal("matchMedia", (query: string) => ({
            get matches() {
                return query === "(min-width: 1024px)" && wide
            },
            addEventListener: (_: string, listener: (event: {matches: boolean}) => void) =>
                query === "(min-width: 1024px)" && listeners.add(listener),
            removeEventListener: (_: string, listener: (event: {matches: boolean}) => void) =>
                listeners.delete(listener),
        }))
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                disconnect() {}
            },
        )
        await mount()
        await typeInAddedEvaluator()
        const before = panel()
        expect(dialog().querySelector('[role="separator"]')).toBeNull()
        await act(async () => {
            wide = true
            for (const listener of listeners) listener({matches: true})
        })
        await settle()
        expect(dialog().querySelector('[role="separator"]')).not.toBeNull()
        // The same panel element: it did not mount again, so nothing was cleared.
        expect(panel()).toBe(before)
        expect(panel()?.textContent).toContain("1 change to this test case")
        expect(store.get(annotationFormController.selectors.pendingChangeCount("sc-1"))).toBe(1)
    })

    it("A closed run is read only and offers Reopen run", async () => {
        await mount({closed: true})
        await press("Annotate")
        expect(panel()?.textContent).toContain("This run is closed. Reopen it to add feedback.")
        expect(buttonNamed("Save")).toBeUndefined()
        await press("Reopen run")
        expect(evaluationsClient.openRun).toHaveBeenCalledWith(
            {run_id: expect.any(String)},
            {queryParams: {project_id: "pr"}},
        )
    })
})
