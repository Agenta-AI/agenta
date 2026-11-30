import {describe, expect, it} from "vitest"

import {
    DEFAULT_TRACES_VIEW,
    ownEvaluatorKey,
    parseTracesView,
    setTracesColumnsHidden,
    TRACES_COLUMN_WIDTH,
    TRACES_VIEW_KEY,
    tracesHiddenCount,
    tracesHiddenKeys,
    tracesWithDensity,
} from "../../src/table/tracesView"

const SLUGS = ["tone", "brevity"]

describe("traces view", () => {
    it("is kept under its own key, apart from the Scenarios views", () => {
        expect(TRACES_VIEW_KEY).toBe("agenta:observability:traces-view")
        expect(parseTracesView(null)).toBe(DEFAULT_TRACES_VIEW)
    })

    it("hides ID, Span type, Usage and every own evaluator column by default", () => {
        expect([...tracesHiddenKeys(DEFAULT_TRACES_VIEW, SLUGS)]).toEqual([
            "key",
            "span_type",
            "usage",
            "evaluator:tone",
            "evaluator:brevity",
        ])
    })

    it("gives an evaluator its own column and hides the summary on request", () => {
        let view = setTracesColumnsHidden(
            DEFAULT_TRACES_VIEW,
            SLUGS,
            [ownEvaluatorKey("tone")],
            false,
        )
        view = setTracesColumnsHidden(view, SLUGS, ["evaluators"], true)
        const hidden = tracesHiddenKeys(view, SLUGS)
        expect(hidden.has("evaluator:tone")).toBe(false)
        expect(hidden.has("evaluators")).toBe(true)
        expect(tracesHiddenCount(hidden)).toBe(4)
    })

    it("drops the user's widths with a new density", () => {
        const view = {...DEFAULT_TRACES_VIEW, widths: {inputs: 300}}
        expect(tracesWithDensity(view, "comfortable")).toMatchObject({
            density: "comfortable",
            widths: {},
        })
    })

    it("fits the default Compact columns in the 1,070 px content column", () => {
        const w = TRACES_COLUMN_WIDTH.compact
        const shown = [
            "select",
            "name",
            "inputs",
            "outputs",
            "evaluators",
            "duration",
            "cost",
            "timestamp",
            "status",
            "actions",
        ]
        expect(shown.reduce((sum, key) => sum + w[key], 0)).toBeLessThanOrEqual(1070)
    })
})
