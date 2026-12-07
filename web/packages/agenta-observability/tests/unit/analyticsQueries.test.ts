import {beforeEach, describe, expect, it, vi} from "vitest"

const api = vi.hoisted(() => ({
    analytics: vi.fn(async (_params: unknown) => ({buckets: []})),
    traces: vi.fn(async (_params: unknown) => ({spans: []})),
}))

vi.mock("@agenta/entities/trace", () => ({
    fetchSpansAnalytics: api.analytics,
    fetchAllPreviewTraces: api.traces,
}))

const {fetchAnalyticsBuckets, fetchAnalyticsRunSpans, filterConditions} = await import(
    "../../src/analytics/queries"
)

const WINDOW = {oldest: 0, newest: 7 * 24 * 3600_000, interval: 24 * 60}
const NO_FILTERS = {agent: [], model: []}

/** One key of an attribute, matched exactly: "opus" is not "opus[1m]", "Opus" is not "opus". */
const exact = (key: string, value: string) => ({
    field: "attributes",
    key,
    operator: "matches",
    value,
    options: {case_sensitive: true, exact_match: true},
})
const MODEL = "ag.data.parameters.agent.llm.model"
const PROVIDER = "ag.data.parameters.agent.llm.provider"

const sentConditions = (mock: typeof api.analytics | typeof api.traces) =>
    ((mock.mock.calls.at(-1)?.[0] as {filter: {conditions: unknown[]}}).filter.conditions)

/**
 * The breakdown splits cost and tokens with one request per model or provider. An `is` on an
 * attribute key tests containment on all of `attributes`, which lets Postgres read every span
 * that ever carried the value; a busy model then ran past the statement timeout and every
 * model in the breakdown read $0 while "Other" held 100%. Each request reads the key exactly.
 */
describe("analytics conditions on a model or provider", () => {
    beforeEach(() => {
        api.analytics.mockClear()
        api.traces.mockClear()
    })

    it("splits by model with an exact match on the model key", async () => {
        await fetchAnalyticsBuckets({
            projectId: "p",
            name: "overview",
            window: WINDOW,
            filters: NO_FILTERS,
            focus: {dim: "model", key: "opus[1m]"},
        })
        expect(sentConditions(api.analytics)).toContainEqual({
            operator: "or",
            conditions: [exact(MODEL, "opus[1m]")],
        })
    })

    it("splits by provider with an exact match on the provider key", async () => {
        await fetchAnalyticsBuckets({
            projectId: "p",
            name: "models",
            window: WINDOW,
            filters: NO_FILTERS,
            focus: {dim: "provider", key: "anthropic"},
        })
        expect(sentConditions(api.analytics)).toContainEqual({
            operator: "or",
            conditions: [exact(PROVIDER, "anthropic")],
        })
    })

    it("filters the page by the picked models with an exact match each", () => {
        expect(filterConditions({agent: [], model: ["sonnet", "opus[1m]"]})).toEqual([
            {operator: "or", conditions: [exact(MODEL, "sonnet"), exact(MODEL, "opus[1m]")]},
        ])
    })

    it("lists a model's runs with an exact match on the model key", async () => {
        await fetchAnalyticsRunSpans({
            projectId: "p",
            window: WINDOW,
            filters: NO_FILTERS,
            focus: {dim: "model", key: "gemini/gemini-4-neon"},
            limit: 10,
        })
        expect(sentConditions(api.traces)).toContainEqual({
            operator: "or",
            conditions: [exact(MODEL, "gemini/gemini-4-neon")],
        })
    })
})
