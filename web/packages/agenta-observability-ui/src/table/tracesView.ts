/**
 * The traces table view: the shared table view under its own key, the columns it can hide, and
 * the widths of each density. Pure: no React.
 *
 * @packageDocumentation
 */

import type {MetricKind} from "@agenta/entities/evaluationRun"
import type {TraceSpanNode} from "@agenta/observability"
import {
    DEFAULT_TABLE_VIEW,
    parseTableView,
    setTableColumnsHidden,
    tableHiddenKeys,
    type TableDensity,
    type TableView,
} from "@agenta/ui/table"

export type TracesView = TableView

export const TRACES_VIEW_KEY = "agenta:observability:traces-view"
export const DEFAULT_TRACES_VIEW: TracesView = DEFAULT_TABLE_VIEW
export const parseTracesView = (raw: unknown): TracesView => parseTableView(raw)

/** The trace columns that can hide, in table order. Name, the check box and the gear always show. */
export const TRACE_FIELD_KEYS = [
    "key",
    "span_type",
    "inputs",
    "outputs",
    "duration",
    "cost",
    "usage",
    "timestamp",
    "status",
] as const
export type TraceFieldKey = (typeof TRACE_FIELD_KEYS)[number]

/** The one column with every evaluator's result of the row. */
export const EVALUATOR_SUMMARY_KEY = "evaluators"

/** The key of a row's annotations: the trace and span the evaluators ran on. */
export const invocationKeyOf = (record: Pick<TraceSpanNode, "invocationIds">) =>
    `${record.invocationIds?.trace_id || ""}:${record.invocationIds?.span_id || ""}`

const OWN_EVALUATOR_PREFIX = "evaluator:"

/** The key of an evaluator's own column. Hidden until the user picks it. */
export const ownEvaluatorKey = (slug: string) => `${OWN_EVALUATOR_PREFIX}${slug}`

// Usage is off so the default columns fit a 1,280 px screen.
const HIDDEN_BY_DEFAULT: readonly string[] = ["key", "span_type", "usage"]

/** The columns hidden by default: ID, Span type, Usage, and every evaluator's own column. */
export function tracesDefaultHidden(evaluatorSlugs: readonly string[]): Set<string> {
    return new Set([...HIDDEN_BY_DEFAULT, ...evaluatorSlugs.map(ownEvaluatorKey)])
}

export function tracesHiddenKeys(
    view: Pick<TracesView, "hide" | "show">,
    evaluatorSlugs: readonly string[],
): Set<string> {
    return tableHiddenKeys(tracesDefaultHidden(evaluatorSlugs), view)
}

export function setTracesColumnsHidden(
    view: TracesView,
    evaluatorSlugs: readonly string[],
    keys: readonly string[],
    hidden: boolean,
): TracesView {
    return setTableColumnsHidden(view, tracesDefaultHidden(evaluatorSlugs), keys, hidden)
}

/** A new density. Its widths differ, so the user's widths go. */
export const tracesWithDensity = (view: TracesView, density: TableDensity): TracesView => ({
    ...view,
    density,
    widths: {},
})

/**
 * Reset layout: the default columns, order and widths. Density and row height stay, as they
 * are not part of the layout.
 */
export const tracesWithResetLayout = (view: TracesView): TracesView => ({
    ...view,
    hide: [],
    show: [],
    order: [],
    widths: {},
})

/** The count after "Columns" in the Display menu: hidden trace columns and the summary. */
export function tracesHiddenCount(hidden: ReadonlySet<string>): number {
    return [...TRACE_FIELD_KEYS, EVALUATOR_SUMMARY_KEY].filter((key) => hidden.has(key)).length
}

/**
 * Column widths in px before the user drags them. In Compact the default columns fit 1,070 px,
 * the content column at a 1,440 px window.
 */
export const TRACES_COLUMN_WIDTH: Record<TableDensity, Record<string, number>> = {
    compact: {
        select: 36,
        key: 96,
        name: 124,
        span_type: 96,
        inputs: 160,
        outputs: 200,
        evaluators: 104,
        duration: 72,
        cost: 72,
        usage: 64,
        timestamp: 164,
        status: 92,
        actions: 38,
    },
    comfortable: {
        select: 36,
        key: 96,
        name: 160,
        span_type: 96,
        inputs: 240,
        outputs: 280,
        evaluators: 200,
        duration: 80,
        cost: 80,
        usage: 72,
        timestamp: 172,
        status: 96,
        actions: 38,
    },
}

/** The width of one metric under an evaluator's own column. */
export function ownMetricWidth(kind: MetricKind, density: TableDensity): number {
    const compact = density === "compact"
    if (kind === "binary") return compact ? 44 : 64
    if (kind === "numeric") return compact ? 52 : 72
    return compact ? 96 : 120
}
