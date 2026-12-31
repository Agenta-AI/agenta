import {describe, expect, it} from "vitest"

import {
    matchesEvaluatorSearch,
    runConfigEvaluatorSummary,
    type RunConfigEvaluatorItem,
} from "../../src/evaluationRun/core/runConfigEvaluators"

const check = (name: string, overrides: Partial<RunConfigEvaluatorItem> = {}) => ({
    name,
    outputNames: ["score", "passed", "reason"],
    human: false,
    version: 1,
    ...overrides,
})

describe("matchesEvaluatorSearch", () => {
    it("An empty or blank search matches every evaluator", () => {
        expect(matchesEvaluatorSearch(check("Exact match"), "")).toBe(true)
        expect(matchesEvaluatorSearch(check("Exact match"), "   ")).toBe(true)
    })

    it("Matches the name without case", () => {
        expect(matchesEvaluatorSearch(check("Bench check: respectful-tone"), "TONE")).toBe(true)
        expect(matchesEvaluatorSearch(check("Bench check: respectful-tone"), "length")).toBe(false)
    })

    it("Matches a returned field and the type", () => {
        expect(matchesEvaluatorSearch(check("A"), " reason ")).toBe(true)
        expect(matchesEvaluatorSearch(check("A", {typeLabel: "Custom feedback"}), "feedback")).toBe(
            true,
        )
        expect(matchesEvaluatorSearch(check("A", {typeLabel: null}), "feedback")).toBe(false)
    })
})

describe("runConfigEvaluatorSummary", () => {
    it("Counts human and automatic evaluators and names the shared version", () => {
        expect(
            runConfigEvaluatorSummary([
                check("a"),
                check("b"),
                check("c", {human: true, outputNames: ["good"]}),
            ]),
        ).toEqual({count: 3, human: 1, automatic: 2, sharedVersion: 1})
    })

    it("Gives no shared version for one evaluator, mixed versions or a missing version", () => {
        expect(runConfigEvaluatorSummary([check("a")]).sharedVersion).toBeNull()
        expect(
            runConfigEvaluatorSummary([check("a"), check("b", {version: 2})]).sharedVersion,
        ).toBeNull()
        expect(
            runConfigEvaluatorSummary([check("a", {version: null}), check("b", {version: null})])
                .sharedVersion,
        ).toBeNull()
    })

    it("An empty list counts nothing", () => {
        expect(runConfigEvaluatorSummary([])).toEqual({
            count: 0,
            human: 0,
            automatic: 0,
            sharedVersion: null,
        })
    })
})
