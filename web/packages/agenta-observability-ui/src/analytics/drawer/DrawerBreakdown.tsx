import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import analyticsCatalog from "@agenta/i18n/catalogs/observabilityUi.analytics"
import {
    formatCompact,
    formatCount,
    formatMetric,
    formatMoney,
    successRate,
    sum,
    type AnalyticsDimension,
    type AnalyticsFilters,
    type AnalyticsFocus,
    type AnalyticsMetric,
    type AnalyticsWindow,
} from "@agenta/observability/analytics"
import {Segmented} from "@agenta/ui/composed"
import {Button, cn} from "@agenta/ui/ui"
import {CaretRight, WarningCircle} from "@phosphor-icons/react"

import {SERIES_COLORS, analyticsColor} from "../colors"
import {unitLabel} from "../labels"
import {
    SPLIT_KEYS,
    useAnalyticsSplit,
    type AnalyticsTools,
    type AnalyticsWindowData,
    type KeyColor,
} from "../useAnalyticsData"

const LIMIT = 8
const OTHER = "__other"

/**
 * How many keys the table splits. Show all is capped at SPLIT_KEYS because the split costs
 * one request per key; keys past the cap fold into the "Other (N)" row.
 */
export const breakdownLimit = (showAll: boolean, keys: number): number =>
    showAll ? Math.min(keys, SPLIT_KEYS) : Math.min(keys, LIMIT)

interface RunRow {
    key: string
    label: string
    runs: number
    failed: number
    /** Null when the split failed: unknown, not zero. */
    cost: number | null
    tokens: number | null
}

const RUN_COLUMNS = [
    {key: "runs", label: "observabilityUi.analytics.colRuns"},
    {key: "success", label: "observabilityUi.analytics.colSuccess"},
    {key: "tokens", label: "observabilityUi.analytics.colTokens"},
    {key: "cost", label: "observabilityUi.analytics.colCost"},
    {key: "avgcost", label: "observabilityUi.analytics.colAvgRun"},
] as const satisfies readonly {key: AnalyticsMetric; label: string}[]

const rowValue = (row: RunRow, metric: AnalyticsMetric): number | null => {
    switch (metric) {
        case "runs":
            return row.runs
        case "success":
            return successRate(row.runs, row.failed)
        case "tokens":
            return row.tokens
        case "cost":
            return row.cost
        case "avgcost":
            return row.runs && row.cost !== null ? row.cost / row.runs : null
        default:
            return row.cost
    }
}

export interface DrawerBreakdownProps {
    data: AnalyticsWindowData
    window: AnalyticsWindow
    filters: AnalyticsFilters
    focus: AnalyticsFocus | null
    dim: AnalyticsDimension
    metric: AnalyticsMetric
    agentName: (id: string) => string
    keyColor: KeyColor
    tools: AnalyticsTools
    unit: string
    onDim: (dim: AnalyticsDimension) => void
    onDrill: (focus: AnalyticsFocus, dim: AnalyticsDimension) => void
    /** The breakdowns offered; all three by default. */
    dims?: readonly AnalyticsDimension[]
}

export const DrawerBreakdown = (props: DrawerBreakdownProps) => {
    const t = useT(analyticsCatalog)
    const dimOptions = [
        {value: "agent", label: t("observabilityUi.analytics.dimAgent")},
        {value: "model", label: t("observabilityUi.analytics.dimModel")},
        {value: "tool", label: t("observabilityUi.analytics.dimTool")},
    ].filter((option) => !props.dims || props.dims.includes(option.value as AnalyticsDimension))
    return (
        <section className="rounded-xl bg-muted px-4 py-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="text-label">{t("observabilityUi.analytics.breakdown")}</span>
                    <Segmented
                        size="sm"
                        options={dimOptions}
                        value={props.dim}
                        onChange={(value) => props.onDim(value as AnalyticsDimension)}
                    />
                </div>
            </div>
            {props.dim === "tool" ? (
                <ToolTable {...props} />
            ) : (
                <RunTable {...props} dim={props.dim} />
            )}
        </section>
    )
}

const RunTable = ({
    data,
    window,
    filters,
    focus,
    dim,
    metric,
    agentName,
    keyColor,
    onDrill,
}: DrawerBreakdownProps & {dim: "agent" | "model"}) => {
    const t = useT(analyticsCatalog)
    const runs = dim === "agent" ? data.agentRuns : data.modelRuns
    const failed = dim === "agent" ? data.agentFailed : data.modelFailed
    const order = dim === "agent" ? data.agentOrder : data.modelOrder
    const [showAll, setShowAll] = useState(false)
    const limit = breakdownLimit(showAll, order.length)
    const top = useMemo(() => order.slice(0, limit), [order, limit])
    const split = useAnalyticsSplit(dim, top, window, filters, true, focus)
    const totals = data.overview.totals
    // Retry shows while the split failed. Failed or loading, its cost and tokens are unknown:
    // zeros would hand the whole total to "Other". A settled 0 stays a number.
    const splitFailed = Boolean(split.status.error)
    const splitUnknown = splitFailed || split.status.pending

    const rows = useMemo<RunRow[]>(() => {
        const out: RunRow[] = top.map((key) => ({
            key,
            label: dim === "agent" ? agentName(key) : key,
            runs: sum(runs[key] ?? []),
            failed: sum(failed[key] ?? []),
            cost: splitUnknown ? null : sum(split.cost[key] ?? []),
            tokens: splitUnknown ? null : sum(split.tokens[key] ?? []),
        }))
        const rest = {
            key: OTHER,
            label:
                order.length > limit
                    ? t("observabilityUi.analytics.otherN", {count: order.length - limit})
                    : t("observabilityUi.analytics.unattributed"),
            runs: totals.runs - sum(out.map((r) => r.runs)),
            failed: totals.failed - sum(out.map((r) => r.failed)),
            cost: splitUnknown ? null : Math.max(0, totals.cost - sum(out.map((r) => r.cost ?? 0))),
            tokens: splitUnknown
                ? null
                : Math.max(0, totals.tokens - sum(out.map((r) => r.tokens ?? 0))),
        }
        if (rest.runs > 0) out.push(rest)
        return out
    }, [
        top,
        limit,
        order.length,
        runs,
        failed,
        splitUnknown,
        split.cost,
        split.tokens,
        totals,
        dim,
        agentName,
        t,
    ])

    const sortKey = RUN_COLUMNS.some((c) => c.key === metric) ? metric : "cost"
    const shareKey: AnalyticsMetric = metric === "runs" || metric === "tokens" ? metric : "cost"
    const sorted = useMemo(
        () =>
            [...rows].sort(
                (a, b) =>
                    Number(a.key === OTHER) - Number(b.key === OTHER) ||
                    (rowValue(b, sortKey) ?? -1) - (rowValue(a, sortKey) ?? -1),
            ),
        [rows, sortKey],
    )
    const shareTotal = sum(rows.map((r) => rowValue(r, shareKey) ?? 0))
    const pending = data.status.overview.pending || split.status.pending

    if (!rows.length) {
        return (
            <div className="py-6 text-center text-body text-muted-foreground">
                {pending
                    ? t("observabilityUi.analytics.loading")
                    : t("observabilityUi.analytics.noRunsInWindow")}
            </div>
        )
    }

    const grid = "grid grid-cols-[minmax(96px,1fr)_40px_54px_60px_60px_64px_44px_12px] gap-2"
    return (
        <div className="-mx-1 overflow-x-auto">
            <div className="min-w-[480px] px-1">
                <div className={cn(grid, "h-7 items-center text-caption text-muted-foreground")}>
                    <span>
                        {dim === "agent"
                            ? t("observabilityUi.analytics.colAgent")
                            : t("observabilityUi.analytics.colConfiguredModel")}
                    </span>
                    {RUN_COLUMNS.map((c) => (
                        <span
                            key={c.key}
                            className={cn(
                                "whitespace-nowrap text-right",
                                c.key === sortKey && "text-foreground",
                            )}
                        >
                            {t(c.label)}
                            {c.key === sortKey ? " ↓" : ""}
                        </span>
                    ))}
                    <span className="text-right">{t("observabilityUi.analytics.colShare")}</span>
                    <span />
                </div>
                {sorted.map((row, i) => {
                    const drillable =
                        row.key !== OTHER && !(focus?.dim === dim && focus.key === row.key)
                    const shareValue = rowValue(row, shareKey)
                    const share = shareTotal ? (shareValue ?? 0) / shareTotal : 0
                    const rate = successRate(row.runs, row.failed)
                    return (
                        <button
                            key={row.key}
                            type="button"
                            disabled={!drillable}
                            onClick={() =>
                                onDrill({dim, key: row.key}, dim === "agent" ? "model" : "agent")
                            }
                            className={cn(
                                grid,
                                "box-border h-row-single w-full items-center border-0 border-t border-solid border-border bg-transparent px-0 text-left text-label font-normal",
                                drillable && "cursor-pointer hover:bg-accent",
                            )}
                        >
                            <span className="flex min-w-0 items-center gap-2">
                                <span
                                    className="size-2 shrink-0 rounded-xs"
                                    style={{
                                        background:
                                            row.key === OTHER
                                                ? analyticsColor("other")
                                                : keyColor(dim, row.key),
                                    }}
                                />
                                <span className="truncate">{row.label}</span>
                            </span>
                            <span className="text-right tabular-nums">{formatCount(row.runs)}</span>
                            <span
                                className="text-right tabular-nums"
                                style={
                                    rate !== null && rate < 90
                                        ? {color: analyticsColor("textBad")}
                                        : undefined
                                }
                            >
                                {formatMetric("success", rate)}
                            </span>
                            <span className="text-right tabular-nums">
                                {row.tokens === null ? "—" : formatCompact(row.tokens)}
                            </span>
                            <span className="text-right tabular-nums">{formatMoney(row.cost)}</span>
                            <span className="text-right tabular-nums">
                                {formatMoney(rowValue(row, "avgcost"))}
                            </span>
                            <span className="text-right text-muted-foreground tabular-nums">
                                {shareValue === null ? "—" : `${Math.round(share * 100)}%`}
                            </span>
                            <span className="text-muted-foreground">
                                {drillable ? <CaretRight size={12} /> : null}
                            </span>
                        </button>
                    )
                })}
            </div>
            {splitFailed ? (
                <div className="mt-2 flex items-center gap-2 text-muted-foreground">
                    <WarningCircle size={14} />
                    <Button variant="outline" size="xs" onClick={split.status.refetch}>
                        {t("observabilityUi.analytics.retry")}
                    </Button>
                </div>
            ) : null}
            {order.length > LIMIT ? (
                <button
                    type="button"
                    onClick={() => setShowAll(!showAll)}
                    className="mt-2 cursor-pointer border-0 bg-transparent p-0 text-meta text-muted-foreground hover:text-foreground"
                >
                    {showAll
                        ? t("observabilityUi.analytics.showTop", {count: LIMIT})
                        : order.length > SPLIT_KEYS
                          ? t("observabilityUi.analytics.showTop", {count: SPLIT_KEYS})
                          : t("observabilityUi.analytics.showAll", {count: order.length})}
                </button>
            ) : null}
        </div>
    )
}

const ToolTable = ({data, tools, focus, filters, unit}: DrawerBreakdownProps) => {
    const t = useT(analyticsCatalog)
    const rows = useMemo(
        () => tools.order.map((key) => ({key, calls: sum(tools.calls[key])})),
        [tools],
    )
    const total = sum(rows.map((r) => r.calls))
    const buckets = data.starts.length || 1
    const narrowed = Boolean(focus) || filters.agent.length > 0 || filters.model.length > 0

    if (!rows.length) {
        return (
            <div className="py-6 text-center text-body text-muted-foreground">
                {tools.status.pending
                    ? t("observabilityUi.analytics.loading")
                    : t("observabilityUi.analytics.noToolCallsInWindow")}
            </div>
        )
    }
    const grid = "grid grid-cols-[minmax(0,1fr)_90px_90px_110px] gap-2.5"
    return (
        <div className="flex flex-col">
            {narrowed ? (
                <span className="mb-1 text-caption text-muted-foreground">
                    {t("observabilityUi.analytics.toolsNotNarrowed")}
                </span>
            ) : null}
            <div className={cn(grid, "h-7 items-center text-caption text-muted-foreground")}>
                <span>{t("observabilityUi.analytics.colTool")}</span>
                <span className="text-right text-foreground">
                    {t("observabilityUi.analytics.colCallsSorted")}
                </span>
                <span className="text-right">
                    {t("observabilityUi.analytics.colPerUnit", {
                        unit:
                            unit === "5 minutes"
                                ? t("observabilityUi.analytics.unitSlot")
                                : unitLabel(unit),
                    })}
                </span>
                <span className="text-right">{t("observabilityUi.analytics.colShare")}</span>
            </div>
            {rows.map((row, i) => (
                <div
                    key={row.key}
                    className={cn(
                        grid,
                        "box-border h-row-single items-center border-0 border-t border-solid border-border text-label font-normal",
                    )}
                >
                    <span className="flex min-w-0 items-center gap-2">
                        <span
                            className="size-2 shrink-0 rounded-xs"
                            style={{
                                background: analyticsColor(SERIES_COLORS[i % SERIES_COLORS.length]),
                            }}
                        />
                        <span className="truncate">{row.key}</span>
                    </span>
                    <span className="text-right tabular-nums">{formatCount(row.calls)}</span>
                    <span className="text-right tabular-nums">
                        {(row.calls / buckets).toFixed(1)}
                    </span>
                    <span className="text-right text-muted-foreground tabular-nums">
                        {total ? Math.round((row.calls / total) * 100) : 0}%
                    </span>
                </div>
            ))}
        </div>
    )
}
