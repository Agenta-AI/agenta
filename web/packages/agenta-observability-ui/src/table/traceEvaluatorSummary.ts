/**
 * The evaluator results of one trace for the traces table: one result per evaluator with the
 * trace's own values (never a mean), the summary cell's count, and the metrics an evaluator's own
 * column shows. Pure: no React.
 *
 * @packageDocumentation
 */

import type {AnnotationDto} from "@agenta/entities/annotation/dto"
import {
    assertionSummary,
    sortEvaluatorResults,
    splitByOrigin,
    type MetricKind,
} from "@agenta/entities/evaluationRun"

import {annotationResults, type AnnotationResult} from "../traceDrawer/annotationResults"

/** One evaluator's result on one trace: its latest annotation, and how many it has. */
export interface TraceEvaluatorResult extends AnnotationResult {
    /** The annotations of this evaluator and origin on the trace; the values are the latest one's. */
    count: number
}

/** What the Evaluators summary cell shows. */
export type TraceEvaluatorSummary =
    | {kind: "none"}
    /** True binary metrics of all binary metrics, and the evaluators that failed. */
    | {kind: "assertions"; passed: number; total: number; failedNames: string[]}
    /** No binary metric: the first number of up to two evaluators. */
    | {kind: "mainNumbers"; items: {name: string; value: number}[]}

const resultGroup = (result: AnnotationResult) => `${result.evaluatorName}\u0000${result.origin}`

/**
 * One result per evaluator and origin, failed first. Two annotations of one evaluator keep the
 * latest one's values and count both.
 */
export function traceEvaluatorResults(
    annotations: readonly AnnotationDto[] | null | undefined,
): TraceEvaluatorResult[] {
    const byGroup = new Map<string, TraceEvaluatorResult>()
    for (const result of annotationResults(annotations)) {
        const group = resultGroup(result)
        const seen = byGroup.get(group)
        if (!seen) {
            byGroup.set(group, {...result, count: 1})
            continue
        }
        const newer = (result.author.at ?? "") > (seen.author.at ?? "")
        byGroup.set(group, {...(newer ? result : seen), count: seen.count + 1})
    }
    return sortEvaluatorResults(
        [...byGroup.values()].map((result) => ({...result, name: result.evaluatorName})),
    )
}

/**
 * The summary cell's value, counted as the drawer's "Passed X of Y": the results that are not
 * human. A trace with only human results counts those.
 */
export function traceEvaluatorSummary(
    results: readonly TraceEvaluatorResult[],
): TraceEvaluatorSummary {
    const {notHuman} = splitByOrigin(results)
    const counted = notHuman.length > 0 ? notHuman : results
    const summary = assertionSummary(counted.map((result) => result.summary))
    if (summary.kind === "assertions") {
        return {
            ...summary,
            failedNames: counted
                .filter((result) => result.summary.failed)
                .map((result) => result.evaluatorName),
        }
    }
    return summary.items.length > 0 ? summary : {kind: "none"}
}

/** A metric an evaluator's own column shows. */
export interface EvaluatorMetricColumn {
    name: string
    kind: MetricKind
}

/**
 * The metrics each evaluator's own column shows, by evaluator: its true or false, number and
 * label metrics on the loaded traces, in the order they first appear. Reasons stay in the drawer.
 */
export function evaluatorMetricColumns(
    annotations: readonly AnnotationDto[] | null | undefined,
): Map<string, EvaluatorMetricColumn[]> {
    const columns = new Map<string, EvaluatorMetricColumn[]>()
    for (const result of annotationResults(annotations)) {
        const list = columns.get(result.evaluatorName) ?? []
        for (const metric of result.summary.short) {
            if (!list.some((column) => column.name === metric.name)) {
                list.push({name: metric.name, kind: metric.kind})
            }
        }
        columns.set(result.evaluatorName, list)
    }
    return columns
}
