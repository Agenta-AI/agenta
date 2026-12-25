import {lazy, Suspense, type ComponentType} from "react"

/**
 * The value and evaluator cells of the traces table, out of the page's first load. The table
 * starts the load when it mounts, so the chunk is ready by the time the traces arrive; until
 * then a cell is empty.
 */
let loading: Promise<typeof import("./traceCells")> | null = null
export const loadTraceCells = () => (loading ??= import("./traceCells"))

const lazyCell = <P extends object>(
    pick: (cells: typeof import("./traceCells")) => ComponentType<P>,
) => {
    const Lazy = lazy(() => loadTraceCells().then((cells) => ({default: pick(cells)})))
    const Cell = (props: P) => (
        <Suspense fallback={null}>
            <Lazy {...props} />
        </Suspense>
    )
    return Cell
}

export const TraceValueCell = lazyCell((cells) => cells.TraceValueCell)
export const EvaluatorSummaryCell = lazyCell((cells) => cells.EvaluatorSummaryCell)
export const EvaluatorMetricValueCell = lazyCell((cells) => cells.EvaluatorMetricValueCell)
