// @vitest-environment jsdom
/**
 * The breakdown by model reads runs from one request and cost and tokens from one request per
 * model. When that split fails (a 504 on one model fails them all), the table must not show
 * $0 per model and hand the whole cost to "Other": cost and tokens are unknown, and Retry asks
 * again.
 */
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("@agenta/i18n", async (original) => ({
    ...(await original<object>()),
    useT: () => (key: string, vars?: Record<string, unknown>) =>
        vars ? `${key}(${JSON.stringify(vars)})` : key,
}))
vi.mock("@agenta/i18n/catalogs/observabilityUi.analytics", () => ({default: {}}))

const split = vi.hoisted(() => ({
    value: null as unknown,
    refetch: vi.fn(),
}))
vi.mock("../../src/analytics/useAnalyticsData", () => ({
    SPLIT_KEYS: 25,
    useAnalyticsSplit: () => split.value,
}))

const {DrawerBreakdown} = await import("../../src/analytics/drawer/DrawerBreakdown")

const MODELS: [string, number][] = [
    ["opus[1m]", 261],
    ["gemini/gemini-4-neon", 150],
    ["gpt-6.1-sol", 12],
    ["opus", 5],
    ["gpt-5.6-luna", 4],
    ["gpt-6.2-astra", 4],
    ["claude-fable-5", 2],
    ["sonnet", 2],
    ["gpt-5.6-sol", 1],
]
const modelRuns = Object.fromEntries(MODELS.map(([key, runs]) => [key, [runs]]))

const data = {
    starts: [0],
    modelRuns,
    modelFailed: {},
    modelOrder: MODELS.map(([key]) => key),
    agentRuns: {},
    agentFailed: {},
    agentOrder: [],
    overview: {
        points: [],
        totals: {
            cost: 610.32,
            runs: 441,
            failed: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            tokens: 1_000_000_000,
        },
    },
    status: {overview: {pending: false, error: null, refetch: () => {}}},
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    split.refetch.mockClear()
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const mount = () =>
    act(async () =>
        root.render(
            <DrawerBreakdown
                data={data as never}
                window={{oldest: 0, newest: 24 * 3600_000, interval: 24 * 60}}
                filters={{agent: [], model: []}}
                focus={null}
                dim="model"
                metric="cost"
                agentName={(id) => id}
                keyColor={() => "red"}
                tools={{calls: {}, order: [], status: {} as never}}
                unit="day"
                onDim={() => {}}
                onDrill={() => {}}
            />,
        ),
    )

/** Each table row's cells, by its label. */
const rows = () =>
    Object.fromEntries(
        [...host.querySelectorAll("button.grid")].map((row) => {
            const cells = [...row.children].map((cell) => cell.textContent ?? "")
            return [cells[0], cells.slice(1)]
        }),
    )

describe("DrawerBreakdown by model", () => {
    it("shows unknown cost and tokens, not $0 and Other at 100%, when the split failed", async () => {
        split.value = {
            cost: {},
            tokens: {},
            status: {pending: false, error: new Error("504"), refetch: split.refetch},
        }
        await mount()

        const table = rows()
        const other = 'observabilityUi.analytics.otherN({"count":1})'
        // [runs, success, tokens, cost, avg/run, share, caret]
        expect(table["opus[1m]"].slice(0, 6)).toEqual(["261", "100.0%", "—", "—", "—", "—"])
        expect(table["gemini/gemini-4-neon"].slice(2, 6)).toEqual(["—", "—", "—", "—"])
        expect(table[other].slice(0, 6)).toEqual(["1", "100.0%", "—", "—", "—", "—"])
        expect(host.textContent).not.toContain("$0.000")

        const retry = [...host.querySelectorAll("button")].find(
            (b) => b.textContent === "observabilityUi.analytics.retry",
        )
        expect(retry).toBeDefined()
        await act(async () => retry?.click())
        expect(split.refetch).toHaveBeenCalledTimes(1)
    })

    it("shows each model's cost and tokens once the split loads", async () => {
        split.value = {
            cost: {"opus[1m]": [390.12], "gemini/gemini-4-neon": [205.23]},
            tokens: {"opus[1m]": [588_000_000], "gemini/gemini-4-neon": [407_000_000]},
            status: {pending: false, error: null, refetch: split.refetch},
        }
        await mount()

        const table = rows()
        expect(table["opus[1m]"].slice(2, 6)).toEqual(["588M", "$390.12", "$1.49", "64%"])
        expect(table["gemini/gemini-4-neon"].slice(2, 4)).toEqual(["407M", "$205.23"])
        expect(
            [...host.querySelectorAll("button")].some(
                (b) => b.textContent === "observabilityUi.analytics.retry",
            ),
        ).toBe(false)
    })

    it("keeps cost and tokens unknown while Retry loads, then shows them, zeros included", async () => {
        split.value = {
            cost: {},
            tokens: {},
            status: {pending: false, error: new Error("504"), refetch: split.refetch},
        }
        await mount()
        const retryButton = () =>
            [...host.querySelectorAll("button")].find(
                (b) => b.textContent === "observabilityUi.analytics.retry",
            )
        await act(async () => retryButton()?.click())
        expect(split.refetch).toHaveBeenCalledTimes(1)

        // TanStack clears the error and goes back to pending while the retry runs.
        split.value = {
            cost: {},
            tokens: {},
            status: {pending: true, error: null, refetch: split.refetch},
        }
        await mount()
        let table = rows()
        const other = 'observabilityUi.analytics.otherN({"count":1})'
        expect(table["opus[1m]"].slice(2, 6)).toEqual(["—", "—", "—", "—"])
        expect(table[other].slice(2, 6)).toEqual(["—", "—", "—", "—"])
        expect(host.textContent).not.toContain("$0.000")
        expect(host.textContent).not.toContain("100%")
        expect(retryButton()).toBeUndefined()

        split.value = {
            cost: {
                "opus[1m]": [390.12],
                "gemini/gemini-4-neon": [205.23],
                "gpt-5.6-luna": [0],
            },
            tokens: {
                "opus[1m]": [588_000_000],
                "gemini/gemini-4-neon": [407_000_000],
                "gpt-5.6-luna": [0],
            },
            status: {pending: false, error: null, refetch: split.refetch},
        }
        await mount()
        table = rows()
        expect(table["opus[1m]"].slice(2, 6)).toEqual(["588M", "$390.12", "$1.49", "64%"])
        // A model that really cost nothing reads as zero once the split has settled.
        expect(table["gpt-5.6-luna"].slice(2, 6)).toEqual(["0", "$0.000", "$0.000", "0%"])
        expect(retryButton()).toBeUndefined()
    })

    it("shows the whole total in one row when there is no model to split", async () => {
        split.value = {
            cost: {},
            tokens: {},
            status: {pending: false, error: null, refetch: split.refetch},
        }
        await act(async () =>
            root.render(
                <DrawerBreakdown
                    data={{...data, modelRuns: {}, modelOrder: []} as never}
                    window={{oldest: 0, newest: 24 * 3600_000, interval: 24 * 60}}
                    filters={{agent: [], model: []}}
                    focus={null}
                    dim="model"
                    metric="cost"
                    agentName={(id) => id}
                    keyColor={() => "red"}
                    tools={{calls: {}, order: [], status: {} as never}}
                    unit="day"
                    onDim={() => {}}
                    onDrill={() => {}}
                />,
            ),
        )
        expect(rows()["observabilityUi.analytics.unattributed"].slice(0, 6)).toEqual([
            "441",
            "100.0%",
            "1B",
            "$610.32",
            "$1.38",
            "100%",
        ])
    })
})
