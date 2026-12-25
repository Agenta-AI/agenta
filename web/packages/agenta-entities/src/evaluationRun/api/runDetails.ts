/**
 * Run details API: the scenario pages of one run and the run-level metrics of a set of runs.
 *
 * Each function throws when the request fails or the response does not match its schema, so a
 * caller never mistakes a failed request for an empty result.
 *
 * @packageDocumentation
 */

import {getEvaluationsClient} from "@agenta/sdk/resources"
import {getAgentaApiUrl, axios} from "@agenta/shared/api"
import {z} from "zod"

import {
    evaluationMetricsResponseSchema,
    evaluationResultsResponseSchema,
    type EvaluationMetric,
} from "../core"

export const evaluationRunScenarioSchema = z.object({
    id: z.string(),
    run_id: z.string(),
    status: z.string().nullable().optional(),
    testcase_id: z.string().nullable().optional(),
    timestamp: z.string().nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
    created_by_id: z.string().nullable().optional(),
})
export type EvaluationRunScenario = z.infer<typeof evaluationRunScenarioSchema>

const scenariosPageResponseSchema = z.object({
    scenarios: z.array(evaluationRunScenarioSchema).default([]),
    windowing: z.object({next: z.string().nullable().optional()}).nullable().optional(),
})

export interface EvaluationScenariosPageParams {
    projectId: string
    runId: string
    limit: number
    cursor?: string | null
    /** "descending" for online runs (newest first), "ascending" for the others. */
    order: "ascending" | "descending"
}

export interface EvaluationScenariosPage {
    scenarios: EvaluationRunScenario[]
    nextCursor: string | null
}

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown, what: string): T {
    const parsed = schema.safeParse(data)
    if (!parsed.success) throw new Error(`The ${what} response did not match the expected shape.`)
    return parsed.data
}

/** `POST /evaluations/scenarios/query`: one window of a run's scenarios. */
export async function queryEvaluationScenariosPage({
    projectId,
    runId,
    limit,
    cursor,
    order,
}: EvaluationScenariosPageParams): Promise<EvaluationScenariosPage> {
    const response = await axios.post(
        `${getAgentaApiUrl()}/evaluations/scenarios/query`,
        {
            scenario: {run_ids: [runId]},
            windowing: {limit, order, ...(cursor ? {next: cursor} : {})},
        },
        {params: {project_id: projectId}},
    )
    const page = parseOrThrow(scenariosPageResponseSchema, response?.data, "scenarios")
    // The route returns no windowing today. Scenarios are read in id order (UUID v7), so a full
    // page continues after its last id; a short page is the last one.
    const last = page.scenarios.at(-1)
    const fallback = last && page.scenarios.length >= limit ? last.id : null
    return {scenarios: page.scenarios, nextCursor: page.windowing?.next ?? fallback}
}

/**
 * `POST /evaluations/metrics/query` for the run-level rows of a set of runs (no scenario rows).
 *
 * One request returns both the static row of each run and, for online runs, the rows with a
 * `timestamp`: the body sends no `timestamps` filter, so the API does not narrow by it.
 */
export async function queryRunLevelMetrics({
    projectId,
    runIds,
}: {
    projectId: string
    runIds: string[]
}): Promise<EvaluationMetric[]> {
    if (runIds.length === 0) return []
    const response = await axios.post(
        `${getAgentaApiUrl()}/evaluations/metrics/query`,
        {metrics: {run_ids: runIds, scenario_ids: false}},
        {params: {project_id: projectId}},
    )
    return parseOrThrow(evaluationMetricsResponseSchema, response?.data, "metrics").metrics
}

/**
 * `POST /evaluations/metrics/query` for every per-test-case row of one run (`scenario_ids: true`),
 * at most `limit` rows. The overview counts the test cases that passed from them.
 */
export async function queryRunScenarioMetrics({
    projectId,
    runId,
    limit,
}: {
    projectId: string
    runId: string
    limit: number
}): Promise<EvaluationMetric[]> {
    const response = await getEvaluationsClient().queryMetrics(
        {metrics: {run_ids: [runId], scenario_ids: true}, windowing: {limit}},
        {queryParams: {project_id: projectId}},
    )
    return parseOrThrow(evaluationMetricsResponseSchema, response, "scenario metrics").metrics
}

/** One step of one test case whose result is `failure` or `errors`. */
export interface FailedStep {
    scenarioId: string
    stepKey: string
}

/**
 * `POST /evaluations/results/query` for the step results of one run whose status is `failure` or
 * `errors`, at most `limit` rows. The stored step status tells whether a step failed; the trace
 * errors metric does not, because it also counts errors that the application recovered from.
 */
export async function queryRunFailedSteps({
    projectId,
    runId,
    limit,
}: {
    projectId: string
    runId: string
    limit: number
}): Promise<FailedStep[]> {
    const response = await getEvaluationsClient().queryResults(
        {result: {run_ids: [runId], statuses: ["failure", "errors"]}, windowing: {limit}},
        {queryParams: {project_id: projectId}},
    )
    return parseOrThrow(evaluationResultsResponseSchema, response, "failed results").results.map(
        (result) => ({scenarioId: result.scenario_id, stepKey: result.step_key}),
    )
}
