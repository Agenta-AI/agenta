import type {ComponentType, Key, ReactNode} from "react"

import type {MetricKind} from "@agenta/entities/evaluationRun"
import type {CatalogKey} from "@agenta/i18n"
import columnsCatalog from "@agenta/i18n/catalogs/observabilityUi.columns"
import {
    getCost,
    getLatency,
    getTokens,
    getTraceInputs,
    getTraceOutputs,
} from "@agenta/observability"
import type {TraceSpanNode} from "@agenta/observability"
import {CopyTooltip as TooltipWithCopyAction} from "@agenta/ui/copy-tooltip"
import {
    ColumnVisibilityMenuTrigger,
    type ColumnDefs,
    type ExtendedColumn,
    type TableDensity,
    type TableRowHeight,
} from "@agenta/ui/table"
import {cn} from "@agenta/ui/ui"

import {CostCell} from "../cells/CostCell"
import {DurationCell} from "../cells/DurationCell"
import {EvaluatorMetricValueCell} from "../cells/EvaluatorMetricValueCell"
import {
    EvaluatorSummaryCell,
    invocationKeyOf,
    type EvaluatorResultsCardProps,
} from "../cells/EvaluatorSummaryCell"
import {SpanIdChip} from "../cells/SpanIdChip"
import {SpanNameCell} from "../cells/SpanNameCell"
import {StatusRenderer} from "../cells/StatusRenderer"
import {TimestampCell} from "../cells/TimestampCell"
import {TraceValueCell} from "../cells/TraceValueCell"
import {UsageCell} from "../cells/UsageCell"
import {
    EVALUATOR_SUMMARY_KEY,
    ownEvaluatorKey,
    ownMetricWidth,
    TRACES_COLUMN_WIDTH,
} from "../table/tracesView"

type ColumnsKey = CatalogKey<typeof columnsCatalog>
type ColumnLabel = ColumnsKey extends `observabilityUi.columns.${infer Name}` ? Name : never

/** An evaluator with its own column, and the metrics under its name. */
export interface OwnEvaluatorColumn {
    slug: string
    metrics: {name: string; kind: MetricKind}[]
}

interface ObservabilityColumnsProps {
    evaluatorSlugs: string[]
    /**
     * Translates the column titles. Without it the titles are English: the CSV export matches
     * its headers to these titles, so it must not pass one.
     */
    t?: (key: ColumnsKey) => string
    density?: TableDensity
    rowHeight?: TableRowHeight
    /** The evaluators the user gave their own column, in table order. */
    ownEvaluators?: OwnEvaluatorColumn[]
    /** The card a click on the Evaluators summary opens; without it the cell does not open. */
    EvaluatorResultsCard?: ComponentType<EvaluatorResultsCardProps>
    onOpenTrace?: (record: TraceRow) => void
}

// Row alias: TraceSpanNode lacks the required key + index signature of InfiniteTableRowBase.
export type TraceRow = TraceSpanNode & {key: Key; [key: string]: unknown}

// Table column extended with props consumed by the InfiniteVirtualTable layer.
type ObservabilityColumn = ExtendedColumn<TraceRow>

const collectDefaultHiddenColumnKeys = <T,>(columns: ColumnDefs<T>): string[] => {
    const hiddenKeys = new Set<string>()

    const visit = (cols: ColumnDefs<T>) => {
        cols.forEach((column) => {
            const key = column.key != null ? String(column.key) : null
            if (key && (column as {defaultHidden?: boolean}).defaultHidden) {
                hiddenKeys.add(key)
            }

            if ("children" in column && Array.isArray(column.children)) {
                visit(column.children)
            }
        })
    }

    visit(columns)
    return Array.from(hiddenKeys)
}

export const getObservabilityColumns = ({
    evaluatorSlugs,
    t,
    density = "compact",
    rowHeight = "short",
    ownEvaluators = [],
    EvaluatorResultsCard,
    onOpenTrace,
}: ObservabilityColumnsProps) => {
    const label = (name: ColumnLabel): string =>
        t ? t(`observabilityUi.columns.${name}`) : columnsCatalog.en[name]
    const width = TRACES_COLUMN_WIDTH[density]
    const lines = rowHeight === "tall" ? 3 : 1
    // Every cell is the row's height, so a row never grows with its content.
    const box = (content: ReactNode, align: "start" | "end" = "start") => (
        <div
            className={cn(
                "flex min-w-0 overflow-hidden",
                rowHeight === "tall" ? "h-14 items-start" : "h-5 items-center",
                density === "compact" ? "text-meta" : "text-body-sm",
                align === "end" && "justify-end text-right",
            )}
        >
            {content}
        </div>
    )
    const columns: ObservabilityColumn[] = [
        {
            title: label("id"),
            dataIndex: ["span_id"],
            key: "key",
            width: width.key,
            defaultHidden: true,
            fixed: "left",
            render: (_, record) => {
                const spanId = record.span_id || ""
                const shortId = spanId ? spanId.split("-")[0] : "—"
                return box(
                    <TooltipWithCopyAction copyText={spanId || ""} title={label("copySpanId")}>
                        <SpanIdChip id={shortId} />
                    </TooltipWithCopyAction>,
                )
            },
        },
        {
            title: label("name"),
            dataIndex: ["span_name"],
            key: "name",
            ellipsis: true,
            width: width.name,
            fixed: "left",
            render: (_, record) =>
                box(
                    <SpanNameCell
                        name={record.span_name}
                        type={record.span_type}
                        references={record.references}
                    />,
                ),
        },
        {
            title: label("spanType"),
            key: "span_type",
            dataIndex: ["span_type"],
            defaultHidden: true,
            width: width.span_type,
            render: (_, record) => box(<span className="truncate">{record.span_type}</span>),
        },
        {
            title: label("inputs"),
            key: "inputs",
            width: width.inputs,
            render: (_, record) =>
                box(
                    <TraceValueCell
                        value={getTraceInputs(record)}
                        side="input"
                        density={density}
                        lines={lines}
                    />,
                ),
        },
        {
            title: label("outputs"),
            key: "outputs",
            width: width.outputs,
            render: (_, record) => {
                const outputs = getTraceOutputs(record)
                const exception = record.events?.find((event) => event.name === "exception")
                const errorText =
                    !outputs && exception
                        ? (exception.attributes?.["exception.message"] as string) ||
                          (exception.attributes?.["exception.type"] as string) ||
                          label("exception")
                        : null
                return box(
                    <TraceValueCell
                        value={outputs}
                        side="output"
                        density={density}
                        lines={lines}
                        errorText={errorText}
                    />,
                )
            },
        },
        {
            title: label("evaluators"),
            key: EVALUATOR_SUMMARY_KEY,
            width: width.evaluators,
            columnVisibilityLabel: label("evaluatorsSummary"),
            render: (_, record) =>
                box(
                    <EvaluatorSummaryCell
                        record={record}
                        density={density}
                        lines={lines}
                        ResultsCard={EvaluatorResultsCard}
                        onOpenTrace={onOpenTrace}
                    />,
                ),
        },
        ...ownEvaluators.map(
            ({slug, metrics}): ObservabilityColumn => ({
                title: slug,
                key: ownEvaluatorKey(slug),
                children: metrics.map((metric) => ({
                    title: metric.name,
                    key: `${ownEvaluatorKey(slug)}:${metric.name}`,
                    width: ownMetricWidth(metric.kind, density),
                    exportEnabled: false,
                    render: (_: unknown, record: TraceRow) =>
                        box(
                            <EvaluatorMetricValueCell
                                invocationKey={invocationKeyOf(record)}
                                evaluator={slug}
                                metric={metric.name}
                                kind={metric.kind}
                                density={density}
                            />,
                        ),
                })),
            }),
        ),
        {
            title: label("duration"),
            key: "duration",
            align: "right",
            dataIndex: ["time", "span"],
            width: width.duration,
            render: (_, record) =>
                box(<DurationCell ms={getLatency(record) ?? undefined} />, "end"),
        },
        {
            title: label("cost"),
            key: "cost",
            align: "right",
            dataIndex: ["attributes", "ag", "metrics", "costs", "cumulative", "total"],
            width: width.cost,
            render: (_, record) => box(<CostCell cost={getCost(record) ?? undefined} />, "end"),
        },
        {
            title: label("usage"),
            key: "usage",
            align: "right",
            dataIndex: ["attributes", "ag", "metrics", "tokens", "cumulative", "total"],
            width: width.usage,
            // Off by default so the default columns fit a 1280 screen; Edit columns adds it.
            defaultHidden: true,
            render: (_, record) =>
                box(<UsageCell tokens={getTokens(record) ?? undefined} />, "end"),
        },
        {
            title: label("timestamp"),
            key: "timestamp",
            dataIndex: ["created_at"],
            width: width.timestamp,
            render: (_, record) => box(<TimestampCell timestamp={record?.created_at} />),
        },
        {
            title: label("status"),
            key: "status",
            dataIndex: ["status_code"],
            width: width.status,
            render: (_, record) =>
                box(
                    <StatusRenderer
                        status={record.status_code}
                        message={record.status_message}
                        compact={density === "compact"}
                        showMore
                    />,
                ),
        },
        {
            title: <ColumnVisibilityMenuTrigger variant="icon" label={label("editColumns")} />,
            key: "actions",
            width: width.actions,
            fixed: "right",
            align: "center",
            columnVisibilityLocked: true,
            exportEnabled: false,
            render: () => null,
        },
    ]

    return columns
}

export const getDefaultHiddenObservabilityColumnKeys = ({
    evaluatorSlugs,
}: ObservabilityColumnsProps) =>
    collectDefaultHiddenColumnKeys(getObservabilityColumns({evaluatorSlugs}))
