import type {AnnotationDto} from "@agenta/entities/annotation/dto"
import {describe, expect, it} from "vitest"

import {
    evaluatorMetricColumns,
    traceEvaluatorResults,
    traceEvaluatorSummary,
} from "../../src/table/traceEvaluatorSummary"

const annotation = (
    slug: string,
    metrics: Record<string, unknown>,
    extra: {origin?: string; at?: string; id?: string} = {},
) =>
    ({
        id: extra.id ?? `${slug}-${extra.at ?? "1"}`,
        origin: extra.origin ?? "auto",
        created_at: extra.at ?? "2026-11-28T18:00:00Z",
        references: {evaluator: {slug}},
        data: {outputs: {metrics}},
    }) as unknown as AnnotationDto

describe("traceEvaluatorResults", () => {
    it("gives one result per evaluator with the trace's own values, failed first", () => {
        const results = traceEvaluatorResults([
            annotation("stay-in-its-job", {score: 1, passed: true}),
            annotation("respectful-tone", {score: 0.3, passed: false}),
        ])
        expect(results.map((result) => result.evaluatorName)).toEqual([
            "respectful-tone",
            "stay-in-its-job",
        ])
        expect(results[0].metrics).toEqual([
            {name: "score", value: 0.3},
            {name: "passed", value: false},
        ])
    })

    it("keeps the latest of two results of one evaluator and counts both, never a mean", () => {
        const [result] = traceEvaluatorResults([
            annotation("brevity", {score: 0.2}, {at: "2026-11-28T10:00:00Z"}),
            annotation("brevity", {score: 0.9}, {at: "2026-11-28T12:00:00Z"}),
        ])
        expect(result.count).toBe(2)
        expect(result.metrics).toEqual([{name: "score", value: 0.9}])
    })

    it("has no result without annotations", () => {
        expect(traceEvaluatorResults(undefined)).toEqual([])
        expect(traceEvaluatorSummary([])).toEqual({kind: "none"})
    })
})

describe("traceEvaluatorSummary", () => {
    it("counts the passed true or false metrics and names the failed evaluators", () => {
        const results = traceEvaluatorResults([
            annotation("a", {passed: true}),
            annotation("c", {passed: false}),
            annotation("b", {passed: false}),
        ])
        expect(traceEvaluatorSummary(results)).toEqual({
            kind: "assertions",
            passed: 1,
            total: 3,
            failedNames: ["b", "c"],
        })
    })

    it("counts as the drawer does: human results stay out when others exist", () => {
        const results = traceEvaluatorResults([
            annotation("auto", {passed: true}),
            annotation("review", {approved: false}, {origin: "human"}),
        ])
        expect(traceEvaluatorSummary(results)).toMatchObject({passed: 1, total: 1})
        const humanOnly = traceEvaluatorResults([
            annotation("review", {approved: false}, {origin: "human"}),
        ])
        expect(traceEvaluatorSummary(humanOnly)).toMatchObject({passed: 0, total: 1})
    })

    it("without a true or false metric gives the first numbers, never passed", () => {
        const results = traceEvaluatorResults([
            annotation("coverage", {coverage: 0.81}),
            annotation("brevity", {brevity: 0.64}),
            annotation("depth", {depth: 0.5}),
        ])
        expect(traceEvaluatorSummary(results)).toEqual({
            kind: "mainNumbers",
            items: [
                {name: "coverage", value: 0.81},
                {name: "brevity", value: 0.64},
            ],
        })
    })

    it("with text metrics only has nothing to count", () => {
        const results = traceEvaluatorResults([annotation("notes", {reason: "too long"})])
        expect(traceEvaluatorSummary(results)).toEqual({kind: "none"})
    })
})

describe("evaluatorMetricColumns", () => {
    it("lists each evaluator's short metrics in the order they appear, without reasons", () => {
        const columns = evaluatorMetricColumns([
            annotation("tone", {score: 0.3, reason: "rude"}),
            annotation("tone", {score: 1, passed: true}, {id: "t2"}),
            annotation("length", {ok: true}),
        ])
        expect(columns.get("tone")).toEqual([
            {name: "score", kind: "numeric"},
            {name: "passed", kind: "binary"},
        ])
        expect(columns.get("length")).toEqual([{name: "ok", kind: "binary"}])
    })
})
