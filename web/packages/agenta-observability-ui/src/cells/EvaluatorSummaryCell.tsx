import {memo, useMemo, useState, type ComponentType} from "react"

import {createT} from "@agenta/i18n"
import valueViewCatalog from "@agenta/i18n/catalogs/chat.valueView"
import columnsCatalog from "@agenta/i18n/catalogs/observabilityUi.columns"
import {traceAnnotationInfoAtomFamily} from "@agenta/observability"
import {formatShapeNumber} from "@agenta/shared/utils"
import type {TableDensity} from "@agenta/ui/table"
import {Popover, PopoverContent, PopoverTrigger, cn} from "@agenta/ui/ui"
import {Check, X} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {TraceRow} from "../columns/getObservabilityColumns"
import {
    traceEvaluatorResults,
    traceEvaluatorSummary,
    type TraceEvaluatorResult,
    type TraceEvaluatorSummary,
} from "../table/traceEvaluatorSummary"

/** The card a click on the summary opens. The host draws it: its rows live above this package. */
export interface EvaluatorResultsCardProps {
    results: TraceEvaluatorResult[]
    record: TraceRow
    /** Closes the card and opens the trace drawer. */
    onOpenTrace?: () => void
}

// A cell renders once per row of a long table, so it reads text with no hook of its own.
const tNow = createT(valueViewCatalog, columnsCatalog)

/** A number as the per-row metric cells show it: two decimals between 0 and 1. */
const numberText = (value: number) =>
    value >= 0 && value <= 1 ? value.toFixed(2) : formatShapeNumber(value)

/** The key of a row's annotations: the trace and span the evaluators ran on. */
export const invocationKeyOf = (record: TraceRow) =>
    `${record.invocationIds?.trace_id || ""}:${record.invocationIds?.span_id || ""}`

const Dash = () => <span className="text-muted-foreground">—</span>

const SummaryContent = ({
    summary,
    density,
    lines,
}: {
    summary: TraceEvaluatorSummary
    density: TableDensity
    lines: 1 | 3
}) => {
    if (summary.kind === "none") return <Dash />
    if (summary.kind === "mainNumbers") {
        return (
            <span className="min-w-0 truncate">
                {summary.items.map((item) => `${item.name} ${numberText(item.value)}`).join(" · ")}
            </span>
        )
    }
    const {passed, total, failedNames} = summary
    const failed = passed < total
    const passedOf = tNow("chat.valueView.passedOf", {passed, total})
    return (
        <span className="flex min-w-0 flex-col">
            {density === "compact" ? (
                <span className="flex min-w-0 items-center gap-1.5">
                    <span
                        role="img"
                        aria-label={passedOf}
                        title={passedOf}
                        className={cn("inline-flex", failed ? "text-destructive" : "text-success")}
                    >
                        {failed ? (
                            <X size={14} weight="bold" aria-hidden />
                        ) : (
                            <Check size={14} weight="bold" aria-hidden />
                        )}
                    </span>
                    <span className="truncate font-medium tabular-nums">
                        {tNow("chat.valueView.assertionsValue", {passed, total})}
                    </span>
                </span>
            ) : (
                <span className="flex min-w-0 items-center gap-1.5">
                    <span
                        className={cn(
                            "truncate font-medium tabular-nums",
                            failed && "text-destructive",
                        )}
                    >
                        {passedOf}
                    </span>
                    <span
                        aria-hidden
                        className="flex h-1 w-10 shrink-0 overflow-hidden rounded-sm bg-border-muted"
                    >
                        <span
                            className="bg-success"
                            style={{width: `${(passed / total) * 100}%`}}
                        />
                        <span
                            className="bg-destructive"
                            style={{width: `${((total - passed) / total) * 100}%`}}
                        />
                    </span>
                </span>
            )}
            {lines === 3 && failedNames.length > 0 ? (
                <span
                    title={failedNames.join(", ")}
                    className="mt-0.5 line-clamp-2 text-meta break-words whitespace-normal text-muted-foreground"
                >
                    {tNow("observabilityUi.columns.failedNames", {names: failedNames.join(", ")})}
                </span>
            ) : null}
        </span>
    )
}

/**
 * The Evaluators summary cell: how many of the trace's true or false metrics passed, or its main
 * numbers, with the trace's own values. A click opens the results card; no result is one dash.
 */
export const EvaluatorSummaryCell = memo(function EvaluatorSummaryCell({
    record,
    density,
    lines,
    ResultsCard,
    onOpenTrace,
}: {
    record: TraceRow
    density: TableDensity
    lines: 1 | 3
    ResultsCard?: ComponentType<EvaluatorResultsCardProps>
    onOpenTrace?: (record: TraceRow) => void
}) {
    const {annotations} = useAtomValue(traceAnnotationInfoAtomFamily(invocationKeyOf(record)))
    const results = useMemo(() => traceEvaluatorResults(annotations), [annotations])
    const summary = useMemo(() => traceEvaluatorSummary(results), [results])
    const [open, setOpen] = useState(false)

    if (results.length === 0) return <Dash />
    const content = <SummaryContent summary={summary} density={density} lines={lines} />
    if (!ResultsCard) return content

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={tNow("observabilityUi.columns.evaluatorResults")}
                    // The rest of the row opens the drawer; this cell opens the card.
                    onClick={(event) => event.stopPropagation()}
                    className={cn(
                        "-mx-1 flex w-[calc(100%+8px)] min-w-0 cursor-pointer rounded-sm border-0 bg-transparent px-1 text-left text-inherit hover:bg-accent",
                        lines === 1 ? "items-center" : "items-start",
                        open && "bg-accent",
                    )}
                >
                    {content}
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                className="w-100 p-0"
                aria-label={tNow("observabilityUi.columns.evaluatorResults")}
                onClick={(event) => event.stopPropagation()}
            >
                <ResultsCard
                    results={results}
                    record={record}
                    onOpenTrace={
                        onOpenTrace
                            ? () => {
                                  setOpen(false)
                                  onOpenTrace(record)
                              }
                            : undefined
                    }
                />
            </PopoverContent>
        </Popover>
    )
})

export default EvaluatorSummaryCell
