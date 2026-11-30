import {memo, useMemo} from "react"

import {splitByOrigin, type MetricKind} from "@agenta/entities/evaluationRun"
import {traceAnnotationInfoAtomFamily} from "@agenta/observability"
import {ValueCell} from "@agenta/ui/cell-renderers"
import type {TableDensity} from "@agenta/ui/table"
import {useAtomValue} from "jotai"

import {traceEvaluatorResults} from "../table/traceEvaluatorSummary"

/**
 * One metric of one evaluator in that evaluator's own column: the trace's own value, drawn by its
 * kind. A trace the evaluator did not run on shows a dash.
 */
export const EvaluatorMetricValueCell = memo(function EvaluatorMetricValueCell({
    invocationKey,
    evaluator,
    metric,
    kind,
    density,
}: {
    invocationKey: string
    evaluator: string
    metric: string
    kind: MetricKind
    density: TableDensity
}) {
    const {annotations} = useAtomValue(traceAnnotationInfoAtomFamily(invocationKey))
    const value = useMemo(() => {
        // Automatic results first, as the summary counts them; then the human ones. The first
        // result of this evaluator that has the metric gives the value.
        const {notHuman, human} = splitByOrigin(
            traceEvaluatorResults(annotations).filter(
                (result) => result.evaluatorName === evaluator,
            ),
        )
        return [...notHuman, ...human]
            .flatMap((result) => result.metrics)
            .find((item) => item.name === metric)?.value
    }, [annotations, evaluator, metric])
    return (
        <ValueCell
            value={value}
            metricKind={kind}
            density={density}
            className={kind === "binary" ? "justify-center" : "justify-end"}
        />
    )
})

export default EvaluatorMetricValueCell
