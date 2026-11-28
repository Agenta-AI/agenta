import {beforeEach, describe, expect, it, vi} from "vitest"

const http = vi.hoisted(() => ({post: vi.fn()}))
vi.mock("@agenta/shared/api", async (original) => ({
    ...(await original<typeof import("@agenta/shared/api")>()),
    axios: http,
    getAgentaApiUrl: () => "https://agenta.test/api",
}))

import {fetchJudgeReviews} from "@/features/evaluation-run/focus/useRunReviews"

const review = {
    trace_id: "rv-1",
    span_id: "rv-1-span",
    data: {outputs: {}},
    references: {evaluator: {id: "ev-1"}},
    links: {invocation: {trace_id: "judge-1", span_id: "root"}},
    meta: {verdict: "agree"},
    created_by_id: "u-1",
}

describe("judge reviews read", () => {
    beforeEach(() => {
        http.post.mockReset()
        http.post.mockImplementation(async (url: string) =>
            url.endsWith("/spans/query")
                ? {data: {spans: [{trace_id: "rv-1"}, {trace_id: "rv-1"}]}}
                : {data: {count: 1, traces: [review]}},
        )
    })

    it("Matches the judge results by trace id alone, then reads the linking annotations", async () => {
        const reviews = await fetchJudgeReviews("pr", ["judge-1", "judge-2"])

        const [spansCall, annotationsCall] = http.post.mock.calls
        expect(spansCall[0]).toBe("https://agenta.test/api/spans/query")
        expect(spansCall[1].filtering).toEqual({
            operator: "and",
            conditions: [
                {field: "attributes", key: "ag.type.trace", value: "annotation", operator: "is"},
                // Partial links: a step result stores no span id.
                {
                    field: "links",
                    operator: "in",
                    value: [{trace_id: "judge-1"}, {trace_id: "judge-2"}],
                },
            ],
        })
        expect(annotationsCall[0]).toBe("https://agenta.test/api/simple/traces/query")
        expect(annotationsCall[1]).toEqual({
            links: [{trace_id: "rv-1"}],
            windowing: {limit: 1000},
        })
        expect(reviews.map((item) => [item.judgeTraceId, item.verdict, item.authorId])).toEqual([
            ["judge-1", "agree", "u-1"],
        ])
    })

    it("Reads nothing when no judge result has a trace", async () => {
        expect(await fetchJudgeReviews("pr", [])).toEqual([])
        expect(http.post).not.toHaveBeenCalled()
    })
})
