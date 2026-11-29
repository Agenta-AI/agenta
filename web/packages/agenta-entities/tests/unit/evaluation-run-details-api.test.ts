import {beforeEach, describe, expect, it, vi} from "vitest"

const {postMock, queryMetrics, queryResults} = vi.hoisted(() => ({
    postMock: vi.fn(),
    queryMetrics: vi.fn(),
    queryResults: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", () => ({
    getEvaluationsClient: () => ({queryMetrics, queryResults}),
}))

vi.mock("@agenta/shared/api", () => ({
    axios: {post: postMock},
    getAgentaApiUrl: () => "https://agenta.test/api",
}))

import {
    queryEvaluationScenariosPage,
    queryRunLevelMetrics,
    queryRunFailedSteps,
    queryRunScenarioMetrics,
} from "../../src/evaluationRun"

const scenario = (id: string) => ({id, run_id: "run-1", status: "success"})

beforeEach(() => {
    postMock.mockReset()
    queryMetrics.mockReset()
    queryResults.mockReset()
})

describe("run details API", () => {
    it("Scenario page query sends the run id, limit, order and cursor in the body", async () => {
        postMock.mockResolvedValue({data: {scenarios: [], windowing: {}}})

        await queryEvaluationScenariosPage({
            projectId: "p1",
            runId: "run-1",
            limit: 50,
            cursor: "c-2",
            order: "descending",
        })

        expect(postMock).toHaveBeenCalledWith(
            "https://agenta.test/api/evaluations/scenarios/query",
            {
                scenario: {run_ids: ["run-1"]},
                windowing: {limit: 50, order: "descending", next: "c-2"},
            },
            {params: {project_id: "p1"}},
        )
    })

    it("Scenario page query returns the next cursor from the windowing", async () => {
        postMock.mockResolvedValueOnce({
            data: {scenarios: [scenario("s1"), scenario("s2")], windowing: {next: "c-3"}},
        })
        postMock.mockResolvedValueOnce({data: {scenarios: [scenario("s3")]}})

        const first = await queryEvaluationScenariosPage({
            projectId: "p1",
            runId: "run-1",
            limit: 2,
            order: "ascending",
        })
        const last = await queryEvaluationScenariosPage({
            projectId: "p1",
            runId: "run-1",
            limit: 2,
            cursor: first.nextCursor,
            order: "ascending",
        })

        expect(first.scenarios.map((item) => item.id)).toEqual(["s1", "s2"])
        expect(first.nextCursor).toBe("c-3")
        expect(postMock.mock.calls[0][1].windowing).toEqual({limit: 2, order: "ascending"})
        expect(last).toEqual({scenarios: [scenario("s3")], nextCursor: null})
    })

    it("Scenario pages without windowing continue after the last id of a full page", async () => {
        // The API answers like the scenarios route today: no windowing, rows after `next` by id.
        const rows = Array.from({length: 120}, (_, index) =>
            scenario(`s-${String(index).padStart(3, "0")}`),
        )
        postMock.mockImplementation(async (_url, body) => {
            const {limit, next} = body.windowing
            const start = next ? rows.findIndex((row) => row.id === next) + 1 : 0
            return {data: {count: 0, scenarios: rows.slice(start, start + limit)}}
        })

        const ids: string[] = []
        let cursor: string | null = null
        do {
            const page = await queryEvaluationScenariosPage({
                projectId: "p1",
                runId: "run-1",
                limit: 50,
                cursor,
                order: "ascending",
            })
            ids.push(...page.scenarios.map((item) => item.id))
            cursor = page.nextCursor
        } while (cursor)

        expect(ids).toEqual(rows.map((row) => row.id))
        expect(postMock).toHaveBeenCalledTimes(3)
        expect(postMock.mock.calls[1][1].windowing.next).toBe("s-049")
    })

    it("Scenario page query throws when the request fails", async () => {
        postMock.mockRejectedValue(new Error("Request failed with status code 500"))

        await expect(
            queryEvaluationScenariosPage({
                projectId: "p1",
                runId: "run-1",
                limit: 10,
                order: "ascending",
            }),
        ).rejects.toThrow()
    })

    it("Run level metrics query asks for run metrics without scenarios", async () => {
        postMock.mockResolvedValue({data: {count: 0, metrics: []}})

        await queryRunLevelMetrics({projectId: "p1", runIds: ["run-1", "run-2"]})

        expect(postMock).toHaveBeenCalledWith(
            "https://agenta.test/api/evaluations/metrics/query",
            {metrics: {run_ids: ["run-1", "run-2"], scenario_ids: false}},
            {params: {project_id: "p1"}},
        )
    })
    it("Per-test-case metrics query asks for every scenario row of one run, at most the limit", async () => {
        queryMetrics.mockResolvedValue({
            count: 1,
            metrics: [{id: "m1", run_id: "run-1", scenario_id: "s1", data: {}}],
        })

        const rows = await queryRunScenarioMetrics({projectId: "p1", runId: "run-1", limit: 5000})

        expect(queryMetrics).toHaveBeenCalledWith(
            {metrics: {run_ids: ["run-1"], scenario_ids: true}, windowing: {limit: 5000}},
            {queryParams: {project_id: "p1"}},
        )
        expect(rows.map((row) => row.scenario_id)).toEqual(["s1"])
    })

    it("Per-test-case metrics query throws when the response has the wrong shape", async () => {
        queryMetrics.mockResolvedValue({metrics: "nope"})

        await expect(
            queryRunScenarioMetrics({projectId: "p1", runId: "run-1", limit: 5000}),
        ).rejects.toThrow()
    })

    it("Failed steps query asks for the failure and errors results of one run, at most the limit", async () => {
        queryResults.mockResolvedValue({
            count: 1,
            results: [{run_id: "run-1", scenario_id: "s1", step_key: "app", status: "failure"}],
        })

        const failed = await queryRunFailedSteps({projectId: "p1", runId: "run-1", limit: 5000})

        expect(queryResults).toHaveBeenCalledWith(
            {
                result: {run_ids: ["run-1"], statuses: ["failure", "errors"]},
                windowing: {limit: 5000},
            },
            {queryParams: {project_id: "p1"}},
        )
        expect(failed).toEqual([{scenarioId: "s1", stepKey: "app"}])
    })

    it("Failed steps query throws when the response has the wrong shape", async () => {
        queryResults.mockResolvedValue({results: "nope"})

        await expect(
            queryRunFailedSteps({projectId: "p1", runId: "run-1", limit: 5000}),
        ).rejects.toThrow()
    })
})
