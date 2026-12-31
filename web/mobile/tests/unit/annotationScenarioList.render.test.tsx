// @vitest-environment jsdom
/**
 * The All Annotations tab: statuses, the filter and the search, the annotate sheet, the jump to
 * the focus view and the Add to Testset scope. The controllers are the shared fake, the trace
 * overview is a stub, and menus and selects render inline, so no request is sent.
 */
import {act} from "react"

import {Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const fixture = vi.hoisted(() => ({toast: {success: vi.fn(), error: vi.fn()}, wide: true}))

vi.mock("@agenta/annotation", async (importOriginal) => {
    const fake = await import("../support/annotationSessionFake")
    return {
        ...(await importOriginal<typeof import("@agenta/annotation")>()),
        annotationSessionController: fake.annotationSessionController,
        annotationFormController: fake.annotationFormController,
    }
})
vi.mock("@agenta/entities/trace", async (importOriginal) => {
    const {atom} = await import("jotai")
    type Atom<T> = import("jotai").Atom<T>
    const loaded = atom({isPending: false, isError: false, data: {}})
    interface Span {
        span_id: string
        span_name: string
        attributes: {ag: {data: object}}
    }
    const spans = new Map<string, Atom<Span>>()
    return {
        ...(await importOriginal<typeof import("@agenta/entities/trace")>()),
        traceEntityAtomFamily: () => loaded,
        extractAgData: (span: Span | null) => span?.attributes.ag.data ?? {},
        traceRootSpanAtomFamily: (traceId: string | null) => {
            const key = traceId ?? ""
            if (!spans.has(key)) {
                spans.set(
                    key,
                    atom({
                        span_id: `span-${key}`,
                        span_name: `run ${key}`,
                        attributes: {
                            ag: {
                                data: {
                                    inputs: {messages: [{role: "user", content: `ask ${key}`}]},
                                    outputs: {role: "assistant", content: `reply ${key}`},
                                },
                            },
                        },
                    }),
                )
            }
            return spans.get(key)!
        },
    }
})
vi.mock("@agenta/observability/traceDrawer", async () => {
    const {atom} = await import("jotai")
    return {openTraceDrawerAtom: atom(null, () => undefined)}
})
vi.mock("@agenta/ui/app-message", () => ({message: fixture.toast}))
vi.mock("@agenta/ui/hooks", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/ui/hooks")>()),
    useMediaQuery: () => fixture.wide,
}))
vi.mock("@agenta/ui/ui", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@agenta/ui/ui")>()
    const Pass = ({children}: {children?: React.ReactNode}) => <>{children}</>
    return {
        ...actual,
        DropdownMenu: Pass,
        DropdownMenuTrigger: () => null,
        DropdownMenuContent: Pass,
        DropdownMenuItem: ({
            children,
            onSelect,
        }: {
            children: React.ReactNode
            onSelect: () => void
        }) => (
            <button type="button" role="menuitem" onClick={onSelect}>
                {children}
            </button>
        ),
        Select: ({
            value,
            onValueChange,
            children,
        }: {
            value: string
            onValueChange: (value: string) => void
            children: React.ReactNode
        }) => (
            <select value={value} onChange={(event) => onValueChange(event.target.value)}>
                {children}
            </select>
        ),
        SelectTrigger: () => null,
        SelectContent: Pass,
        SelectItem: ({children, value}: {children: React.ReactNode; value: string}) => (
            <option value={value}>{children}</option>
        ),
    }
})

import {ScenarioListTab} from "@/features/annotations/ScenarioListTab"

import {
    callsOf,
    fakeStore,
    handlers,
    patchSession,
    resetSession,
} from "../support/annotationSessionFake"

let host: HTMLDivElement
let root: Root
const onViewChange = vi.fn()

const TONE_COLUMN = {
    columnType: "annotation",
    key: "tone",
    title: "Tone",
    width: 200,
    outputKeys: ["friendly"],
    annotationDef: {evaluatorSlug: "tone", path: null, stepKey: "step-tone"},
    outputColumns: [
        {
            key: "tone_friendly",
            title: "friendly",
            annotationDef: {evaluatorSlug: "tone", path: "friendly", stepKey: "step-tone"},
        },
    ],
}

const render = async () => {
    await act(async () =>
        root.render(
            <Provider store={fakeStore}>
                <ScenarioListTab queueId="queue-1" onViewChange={onViewChange} />
            </Provider>,
        ),
    )
}
const rows = () => Array.from(host.querySelectorAll<HTMLElement>("[role=button][tabindex='0']"))
const findButton = (scope: ParentNode, label: string) =>
    Array.from(scope.querySelectorAll("button")).find(
        (b) => b.textContent === label || b.getAttribute("aria-label") === label,
    )

beforeEach(() => {
    vi.clearAllMocks()
    fixture.wide = true
    resetSession({
        scenarioRecords: [{id: "s-1"}, {id: "s-2"}],
        traceRefs: {
            "s-1": {traceId: "trace-1", spanId: "span-1"},
            "s-2": {traceId: "trace-2", spanId: "span-2"},
        },
        scenarioStatuses: {"s-1": "failure", "s-2": "success"},
        listColumnDefs: [TONE_COLUMN],
        metricValues: {"s-2:friendly": "very polite"},
        metrics: {"s-1": {tone: {comment: {value: null, type: "string"}}}},
    })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

describe("the All Annotations tab", () => {
    it("A failed scenario shows Failed", async () => {
        await render()
        expect(rows()).toHaveLength(2)
        expect(rows()[0].textContent).toContain("Failed")
        expect(rows()[0].textContent).not.toContain("Pending")
        expect(rows()[0].textContent).toContain("run trace-1")
        expect(rows()[1].textContent).toContain("Success")
        expect(rows()[1].textContent).toContain("friendly:")
        expect(rows()[1].textContent).toContain("very polite")
    })

    it("The status dot uses the shared run status colors", async () => {
        await render()
        // Row 1 failed: the error tone's dot color, no local color map.
        const dot = rows()[0].querySelector("span[aria-hidden].size-1\\.5")
        expect(dot?.className).toContain("bg-destructive")
        expect(dot?.className).not.toContain("bg-current")
    })

    it("A trace queue shows each trace's last input and its reply", async () => {
        await render()
        const headers = Array.from(host.querySelectorAll("[role=columnheader]")).map(
            (h) => h.textContent,
        )
        expect(headers.slice(2, 5)).toEqual(["Item", "Inputs", "Outputs"])
        expect(rows()[0].textContent).toContain("ask trace-1")
        expect(rows()[0].textContent).toContain("reply trace-1")
    })

    it("A test case queue has no inputs and outputs columns", async () => {
        patchSession({queueKind: "testcases"})
        await render()
        const headers = Array.from(host.querySelectorAll("[role=columnheader]")).map(
            (h) => h.textContent,
        )
        expect(headers).not.toContain("Inputs")
    })

    it("On a phone the metrics sit under the item, not in a column", async () => {
        fixture.wide = false
        await render()
        const headers = Array.from(host.querySelectorAll("[role=columnheader]")).map(
            (h) => h.textContent,
        )
        expect(headers).not.toContain("Tone")
        expect(rows()[1].textContent).toContain("very polite")
    })

    it("The status filter keeps only matching rows", async () => {
        await render()
        const select = host.querySelector("select")!
        expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
            "All status",
            "Pending",
            "Queued",
            "Running",
            "Success",
            "Failure",
            "Errors",
            "Cancelled",
        ])
        await act(async () => {
            select.value = "success"
            select.dispatchEvent(new Event("change", {bubbles: true}))
        })
        expect(rows()).toHaveLength(1)
        expect(rows()[0].textContent).toContain("run trace-2")
    })

    it("Search matches a metric value", async () => {
        await render()
        const input = host.querySelector<HTMLInputElement>("input[placeholder='Search']")!
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        await act(async () => {
            setter.call(input, "POLITE")
            input.dispatchEvent(new Event("input", {bubbles: true}))
        })
        // The search waits for typing to pause.
        expect(rows()).toHaveLength(2)
        await act(async () => new Promise((resolve) => setTimeout(resolve, 250)))
        expect(rows()).toHaveLength(1)
        expect(rows()[0].textContent).toContain("run trace-2")
    })

    it("A search shows a row once its matching data arrives", async () => {
        patchSession({metricValues: {}})
        await render()
        const input = host.querySelector<HTMLInputElement>("input[placeholder='Search']")!
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        await act(async () => {
            setter.call(input, "polite")
            input.dispatchEvent(new Event("input", {bubbles: true}))
        })
        await act(async () => new Promise((resolve) => setTimeout(resolve, 250)))
        expect(rows()).toHaveLength(0)
        await act(async () => patchSession({metricValues: {"s-2:friendly": "very polite"}}))
        expect(rows()).toHaveLength(1)
    })

    it("Clicking a row opens Annotate Scenario", async () => {
        await render()
        await act(async () => rows()[0].click())
        expect(document.body.textContent).toContain("Annotate Scenario")
        expect(document.body.textContent).toContain("View Full Trace")
        // The sheet draws the item's content by shape, as the Annotate tab does.
        expect(document.body.querySelector("[role=dialog]")?.textContent).toContain("reply trace-1")
    })

    it("Completing in the sheet shows Scenario completed", async () => {
        patchSession({scenarioStatuses: {"s-1": "pending", "s-2": "success"}})
        patchSession({hasFilledMetrics: {"s-1": true}})
        handlers.submitAnnotations = async () => undefined
        await render()
        await act(async () => rows()[0].click())
        const dialog = document.body.querySelector("[role=dialog]")!
        await act(async () => findButton(dialog, "Mark completed and next")!.click())
        expect(callsOf("submitAnnotations")).toEqual([
            {scenarioId: "s-1", queueId: "queue-1", markComplete: true},
        ])
        expect(fixture.toast.success).toHaveBeenCalledWith("Item marked completed")
    })

    it("Open in Focus View switches to the Annotate tab on that scenario", async () => {
        await render()
        const item = Array.from(rows()[1].querySelectorAll("[role=menuitem]")).find(
            (b) => b.textContent === "Open in Focus View",
        ) as HTMLButtonElement
        await act(async () => item.click())
        expect(callsOf("navigateToIndex")).toEqual([1])
        expect(onViewChange).toHaveBeenCalledWith("annotate")
        // The menu is the row's own control: the sheet stays closed.
        expect(document.body.textContent).not.toContain("Annotate Scenario")
    })

    it("Add to Testset uses the selected rows when some are selected", async () => {
        await render()
        await act(async () => findButton(host, "Add to test set")!.click())
        expect(callsOf("openAddToTestsetModal").at(-1)).toEqual({scope: "all"})

        const checkbox = findButton(rows()[1], "Select item 2")!
        await act(async () => checkbox.click())
        expect(callsOf("setSelectedScenarioIds")).toEqual([["s-2"]])
        expect(document.body.textContent).not.toContain("Annotate Scenario")

        await act(async () => patchSession({selectedScenarioIds: ["s-2"]}))
        await act(async () => findButton(host, "Add to test set")!.click())
        expect(callsOf("openAddToTestsetModal").at(-1)).toEqual({
            scope: "selected",
            scenarioIds: ["s-2"],
        })
    })
})
