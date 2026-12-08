// @vitest-environment jsdom
/**
 * The breakdown treats a pending split as unknown. A split with no keys is a disabled query:
 * TanStack keeps it `isPending` with `fetchStatus: "idle"` forever, so it must read as settled,
 * or a table with no model to split would never show its total.
 */
import {act} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const query = vi.hoisted(() => ({value: null as unknown}))
// Only the split atom and `numberSeries` matter here; the rest of the package stays out.
vi.mock("@agenta/observability/analytics", async () => {
    const {atom: makeAtom} = await import("jotai")
    // One atom each: jotai renders again whenever the atom it reads changes identity.
    const empty = makeAtom(() => ({}))
    const split = makeAtom(() => query.value)
    const none = () => empty
    return {
        EMPTY_FILTERS: {agent: [], model: []},
        PATH: {cost: "cost", tokens: "tokens"},
        bucketOf: () => 0,
        bucketStarts: () => [0],
        keyedSeries: () => ({}),
        numberSeries: () => [0],
        rankKeys: () => [],
        toOverview: () => ({points: [], totals: {}}),
        analyticsAgentNamesAtomFamily: none,
        analyticsBucketsAtomFamily: none,
        analyticsRunsAtomFamily: none,
        analyticsSplitAtomFamily: () => split,
        categorizeFailure: () => ({label: ""}),
    }
})

const {useAnalyticsSplit} = await import("../../src/analytics/useAnalyticsData")

const WINDOW = {oldest: 0, newest: 24 * 3600_000, interval: 24 * 60}
let host: HTMLDivElement
let root: Root
let seen: ReturnType<typeof useAnalyticsSplit> | null = null

const Probe = ({keys}: {keys: string[]}) => {
    seen = useAnalyticsSplit("model", keys, WINDOW, {agent: [], model: []})
    return null
}

beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    seen = null
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const render = (keys: string[]) =>
    act(async () =>
        root.render(
            <Provider store={createStore()}>
                <Probe keys={keys} />
            </Provider>,
        ),
    )

describe("useAnalyticsSplit status", () => {
    it("reads a disabled split (no keys) as settled", async () => {
        query.value = {
            isPending: true,
            fetchStatus: "idle",
            error: null,
            data: undefined,
            refetch: () => {},
        }
        await render([])
        expect(seen?.status.pending).toBe(false)
        expect(seen?.status.error).toBeNull()
    })

    it("reads a split that is fetching with no data yet as pending", async () => {
        query.value = {
            isPending: true,
            fetchStatus: "fetching",
            error: null,
            data: undefined,
            refetch: () => {},
        }
        await render(["opus"])
        expect(seen?.status.pending).toBe(true)
    })
})
