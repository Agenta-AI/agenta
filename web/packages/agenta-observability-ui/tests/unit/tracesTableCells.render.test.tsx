/** @vitest-environment jsdom */
// The traces table cells and its Display menu, drawn from the real components.
import {act, type ReactNode} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

const fixture = vi.hoisted(() => ({annotations: {} as Record<string, unknown[]>}))

vi.mock("@agenta/observability", async () => {
    const {atom} = await import("jotai")
    const cache = new Map<string, unknown>()
    return {
        traceAnnotationInfoAtomFamily: (key: string) => {
            if (!cache.has(key))
                cache.set(
                    key,
                    atom(() => ({annotations: fixture.annotations[key] ?? []})),
                )
            return cache.get(key)
        },
        annotationEvaluatorSlugsAtom: atom(["tone", "brevity"]),
        // The slugs come from the rows; the annotation order only sorts them.
        useObservability: () => ({traces: [{aggregatedEvaluatorMetrics: {tone: {}, brevity: {}}}]}),
    }
})

const {TraceValueCell} = await import("../../src/cells/TraceValueCell")
const {EvaluatorSummaryCell} = await import("../../src/cells/EvaluatorSummaryCell")
const {EvaluatorMetricValueCell} = await import("../../src/cells/EvaluatorMetricValueCell")
const {TracesDisplayMenu} = await import("../../src/table/TracesDisplayMenu")
// The Columns panel is lazy; load its module first so the submenu draws it on open.
await import("../../src/table/TracesColumnsPanel")
const {DEFAULT_TRACES_VIEW} = await import("../../src/table/tracesView")

let host: HTMLDivElement
let root: Root
beforeEach(() => {
    vi.useFakeTimers()
    fixture.annotations = {}
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vi.useRealTimers()
})

// A store per render: the annotations of a key are read once per store.
const render = (node: ReactNode) =>
    act(() => root.render(<Provider store={createStore()}>{node}</Provider>))
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(50)))

const annotation = (slug: string, metrics: Record<string, unknown>) => ({
    id: slug,
    origin: "auto",
    created_at: "2026-11-28T18:00:00Z",
    references: {evaluator: {slug}},
    data: {outputs: {metrics}},
})

const record = {
    key: "r1",
    span_id: "s1",
    span_name: "conversation",
    invocationIds: {trace_id: "t1", span_id: "s1"},
}
const KEY = "t1:s1"

describe("Own evaluator metric cell", () => {
    it("reads the automatic result first, and finds a metric only the human result has", () => {
        fixture.annotations[KEY] = [
            {...annotation("tone", {approved: false}), id: "h", origin: "human"},
            annotation("tone", {approved: true}),
        ]
        render(
            <EvaluatorMetricValueCell
                invocationKey={KEY}
                evaluator="tone"
                metric="approved"
                kind="binary"
                density="compact"
            />,
        )
        const automatic = host.innerHTML
        fixture.annotations[KEY] = [annotation("tone", {approved: true})]
        render(
            <EvaluatorMetricValueCell
                invocationKey={KEY}
                evaluator="tone"
                metric="approved"
                kind="binary"
                density="compact"
            />,
        )
        expect(automatic).toBe(host.innerHTML)
    })

    it("finds the metric in any origin's result of the evaluator", () => {
        // The human result sorts first (it failed), and it has no score; the score is still shown.
        fixture.annotations[KEY] = [
            {...annotation("tone", {approved: false}), id: "h", origin: "human"},
            annotation("tone", {score: 0.9}),
        ]
        render(
            <EvaluatorMetricValueCell
                invocationKey={KEY}
                evaluator="tone"
                metric="score"
                kind="numeric"
                density="compact"
            />,
        )
        expect(host.textContent).toContain("0.9")
    })
})

describe("Inputs and Outputs cells", () => {
    const cell = (value: unknown, side: "input" | "output" = "input", errorText?: string) => (
        <TraceValueCell
            value={value}
            side={side}
            density="compact"
            lines={1}
            errorText={errorText}
        />
    )

    it("draws a conversation as its message count and the last user message", () => {
        render(
            cell({
                messages: [
                    {role: "user", content: "hi, can you build a repair email agent?"},
                    {role: "assistant", content: "Yes."},
                    {role: "user", content: "can we remove the kano skill?"},
                ],
            }),
        )
        expect(host.textContent).toBe("3 messagescan we remove the kano skill?")
    })

    it("shows the whole value with Copy on hover, as the old cells did", async () => {
        render(cell({prompt: "a long question that the one-line cell cuts short"}))
        const box = host.firstElementChild as HTMLElement
        await act(async () => {
            box.dispatchEvent(new MouseEvent("mouseover", {bubbles: true}))
            await vi.advanceTimersByTimeAsync(600)
        })
        const text = document.body.textContent ?? ""
        expect(text).toContain("Copy")
        expect(text.split("a long question").length).toBeGreaterThan(2)
    })

    it("draws one output message as its muted role and text, not a blue label", () => {
        render(cell({completion: [{role: "assistant", content: "Done. I removed it."}]}, "output"))
        expect(host.textContent).toBe("assistantDone. I removed it.")
        expect(host.querySelector(".text-muted-foreground")?.textContent).toBe("assistant")
    })

    it("draws a flat object as key and value in mono, not '{ ...'", () => {
        render(cell({country: "Germany", plan: "pro", seats: 12}))
        const mono = host.querySelector(".font-mono")
        expect(mono?.textContent).toBe("country: Germany, plan: pro, seats: 12")
    })

    it("draws a one-key text input as the text, long text as its first line and line count", () => {
        render(cell({prompt: "Summarize the contract"}))
        expect(host.textContent).toBe("Summarize the contract")
        const contract = ["SEELAND VERSICHERUNGEN AG", ...Array.from({length: 19}, () => "x")]
        render(cell({prompt: contract.join("\n")}))
        expect(host.textContent).toBe("SEELAND VERSICHERUNGEN AG20 lines")
    })

    it("shows an error as the Error badge and the message", () => {
        render(cell(null, "output", "Agent run failed: No user message to send."))
        expect(host.textContent).toBe("ErrorAgent run failed: No user message to send.")
    })
})

describe("Evaluators summary cell", () => {
    const failing = [
        annotation("stay-in-its-job", {score: 1, passed: true}),
        annotation("respectful-tone", {score: 0.3, passed: false}),
        annotation("no-working-notes", {score: 0.95, passed: true}),
    ]
    const Card = ({
        results,
        onOpenTrace,
    }: {
        results: {evaluatorName: string}[]
        onOpenTrace?: () => void
    }) => (
        <div data-testid="card">
            {results.map((result) => result.evaluatorName).join(",")}
            <button type="button" onClick={onOpenTrace}>
                Open trace
            </button>
        </div>
    )

    it("shows one dash for a trace with no results", () => {
        render(<EvaluatorSummaryCell record={record} density="compact" lines={1} />)
        expect(host.textContent).toBe("—")
    })

    it("Compact: a cross and 'X of Y'", () => {
        fixture.annotations[KEY] = failing
        render(<EvaluatorSummaryCell record={record} density="compact" lines={1} />)
        expect(host.textContent).toBe("2 of 3")
        expect(host.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("2 of 3 passed")
        expect(host.querySelector(".text-destructive")).not.toBeNull()
    })

    it("Comfortable: 'X of Y passed' with a bar; tall rows name the failed evaluators", () => {
        fixture.annotations[KEY] = failing
        render(<EvaluatorSummaryCell record={record} density="comfortable" lines={3} />)
        expect(host.textContent).toBe("2 of 3 passedFailed: respectful-tone")
        expect(host.querySelector(".bg-success")?.getAttribute("style")).toContain("66.6")
    })

    it("without true or false metrics shows the first numbers", () => {
        fixture.annotations[KEY] = [
            annotation("coverage", {coverage: 0.81}),
            annotation("brevity", {brevity: 0.64}),
        ]
        render(<EvaluatorSummaryCell record={record} density="compact" lines={1} />)
        expect(host.textContent).toBe("coverage 0.81 · brevity 0.64")
    })

    it("a click opens the results card, failed first, and not the drawer; Open trace opens it", async () => {
        fixture.annotations[KEY] = failing
        const onRow = vi.fn()
        const onOpenTrace = vi.fn()
        render(
            <div onClick={onRow}>
                <EvaluatorSummaryCell
                    record={record}
                    density="compact"
                    lines={1}
                    ResultsCard={Card}
                    onOpenTrace={onOpenTrace}
                />
            </div>,
        )
        const trigger = host.querySelector<HTMLButtonElement>(
            'button[aria-label="Evaluator results"]',
        )!
        await act(async () => {
            trigger.click()
            await vi.advanceTimersByTimeAsync(50)
        })
        const card = document.querySelector('[data-testid="card"]')
        expect(card?.textContent).toContain("respectful-tone,stay-in-its-job,no-working-notes")
        expect(onRow).not.toHaveBeenCalled()
        await act(async () => {
            card?.querySelector("button")?.click()
            await vi.advanceTimersByTimeAsync(50)
        })
        expect(onOpenTrace).toHaveBeenCalledWith(record)
        expect(onRow).not.toHaveBeenCalled()
    })
})

describe("Display menu", () => {
    const openMenu = (trigger: Element | undefined) =>
        act(async () => {
            const node = trigger as HTMLElement | undefined
            node?.focus()
            node?.dispatchEvent(
                new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}),
            )
            await vi.advanceTimersByTimeAsync(50)
        })
    const menuItem = (text: string) =>
        [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
            .reverse()
            .find((node) => node.textContent?.trim().startsWith(text))

    it("lists the trace columns and an own column per evaluator, and applies a pick at once", async () => {
        let view = DEFAULT_TRACES_VIEW
        const onViewChange = vi.fn((change: (current: typeof view) => typeof view) => {
            view = change(view)
        })
        render(<TracesDisplayMenu view={view} onViewChange={onViewChange} />)
        await openMenu(
            [...host.querySelectorAll("button")].find((node) => node.textContent === "Display"),
        )
        expect(menuItem("Density")?.textContent).toBe("DensityCompact")
        expect(menuItem("Columns")?.textContent).toBe("Columns3 hidden")
        await act(async () => {
            menuItem("Columns")?.click()
            await vi.advanceTimersByTimeAsync(50)
        })
        const text = document.body.textContent ?? ""
        expect(text).toContain("TraceName is always shown")
        expect(text).toContain("Evaluators2 on the loaded rows")
        expect(text).toContain("Evaluators (summary)passed of total")
        expect(text).toContain("toneown column")
        const tone = [...document.querySelectorAll("label")].find((node) =>
            node.textContent?.startsWith("tone"),
        )
        await act(async () => {
            tone?.querySelector("button")?.click()
            await vi.advanceTimersByTimeAsync(50)
        })
        expect(view.show).toEqual(["evaluator:tone"])
        await settle()
    })
})
