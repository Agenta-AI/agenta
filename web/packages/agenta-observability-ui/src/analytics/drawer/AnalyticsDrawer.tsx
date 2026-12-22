import {useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import analyticsCatalog from "@agenta/i18n/catalogs/observabilityUi.analytics"
import {
    bucketStarts,
    bucketWindow,
    formatCount,
    formatMetric,
    formatMoney,
    sharePercent,
    successRate,
    sum,
    type AnalyticsDimension,
    type AnalyticsMetric,
    type AnalyticsPoint,
    useAnalyticsViewAtoms,
} from "@agenta/observability/analytics"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {Button, Sheet, SheetContent, SheetDescription, SheetTitle, cn} from "@agenta/ui/ui"
import {CaretLeft, CaretRight, X} from "@phosphor-icons/react"
import {useAtom, useAtomValue} from "jotai"

import {stackSeries} from "../cards/GroupedCard"
import {ChartTooltipPanel} from "../charts/ChartTooltipPanel"
import {TimeChart} from "../charts/TimeChart"
import {analyticsColor} from "../colors"
import {bucketUnit, fullLabel, groupKeyLabel, shortLabel, unitLabel} from "../labels"
import {
    SPLIT_KEYS,
    useAnalyticsSplit,
    useAnalyticsTools,
    useAnalyticsWindowData,
    type KeyColor,
} from "../useAnalyticsData"
import {useRangeLabel} from "../useRangeLabel"

import {DrawerBreakdown} from "./DrawerBreakdown"
import {DrawerRuns} from "./DrawerRuns"

const METRIC_LABEL = {
    cost: "observabilityUi.analytics.metricCost",
    runs: "observabilityUi.analytics.metricRuns",
    success: "observabilityUi.analytics.metricSuccess",
    tokens: "observabilityUi.analytics.metricTokens",
    tools: "observabilityUi.analytics.metricTools",
    avgcost: "observabilityUi.analytics.metricAvgCost",
} as const satisfies Record<AnalyticsMetric, string>

const METRIC_LOWER = {
    cost: "observabilityUi.analytics.lowerCost",
    runs: "observabilityUi.analytics.lowerRuns",
    success: "observabilityUi.analytics.lowerSuccess",
    tokens: "observabilityUi.analytics.lowerTokens",
    tools: "observabilityUi.analytics.lowerTools",
    avgcost: "observabilityUi.analytics.lowerAvgCost",
} as const satisfies Record<AnalyticsMetric, string>

const LOCKED_AGENT_DIMS: readonly AnalyticsDimension[] = ["model"]

const TILES: AnalyticsMetric[] = ["cost", "runs", "success", "tokens", "avgcost", "tools"]

/** Tile labels stay on one line in a sixth of the drawer. */
const TILE_LABEL = {
    ...METRIC_LABEL,
    success: "observabilityUi.analytics.tileSuccess",
    avgcost: "observabilityUi.analytics.tileAvgCost",
} as const satisfies Record<AnalyticsMetric, string>

const STACKABLE: AnalyticsMetric[] = ["cost", "runs", "tokens"]

const additive = (metric: AnalyticsMetric) => metric !== "success" && metric !== "avgcost"

const pointValue = (metric: AnalyticsMetric, p: AnalyticsPoint, tools: number): number | null => {
    switch (metric) {
        case "cost":
            return p.cost
        case "runs":
            return p.runs
        case "success":
            return successRate(p.runs, p.failed)
        case "tokens":
            return p.tokens
        case "avgcost":
            return p.runs ? p.cost / p.runs : null
        case "tools":
            return tools
    }
}

const UNIT_VIEW = {
    week: "observabilityUi.analytics.viewWeek",
    day: "observabilityUi.analytics.viewDay",
    hour: "observabilityUi.analytics.viewHour",
    "5 minutes": "observabilityUi.analytics.view5Minutes",
} as const

export interface AnalyticsDrawerProps {
    agentName: (id: string) => string
    /** The page's color per agent or model, so a key reads the same in the drawer. */
    keyColor: KeyColor
    onOpenTrace?: (traceId: string) => void
}

export const AnalyticsDrawer = ({agentName, keyColor, onOpenTrace}: AnalyticsDrawerProps) => {
    const [state, setState] = useAtom(useAnalyticsViewAtoms().drawer)
    return (
        <Sheet open={state !== null} onOpenChange={(open) => !open && setState(null)}>
            <SheetContent
                side="responsive"
                className="flex flex-col gap-0 p-0 [--ag-sheet-responsive-width:640px]"
                aria-describedby={undefined}
            >
                {state ? (
                    <DrawerBody
                        agentName={agentName}
                        keyColor={keyColor}
                        onOpenTrace={onOpenTrace}
                    />
                ) : null}
            </SheetContent>
        </Sheet>
    )
}

const DrawerBody = ({agentName, keyColor, onOpenTrace}: AnalyticsDrawerProps) => {
    const t = useT(analyticsCatalog)
    const view = useAnalyticsViewAtoms()
    const [state, setState] = useAtom(view.drawer)
    const pageWindow = useAtomValue(view.window)
    const {label: rangeLabel} = useRangeLabel()
    const [readerFilters, setFilters] = useAtom(view.filters)
    // The data reads the page's filters with its locked agent; the reader edits only their own.
    const filters = useAtomValue(view.queryFilters)
    const [hovered, setHovered] = useState<number | null>(null)
    const scrollRef = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(scrollRef)

    const pageStarts = useMemo(() => bucketStarts(pageWindow), [pageWindow])
    const bucket = state?.bucket ?? null
    // Stable identity: the window keys every query and the breakdown's table effect.
    const window = useMemo(
        () => (bucket === null ? pageWindow : bucketWindow(pageWindow, bucket)),
        [pageWindow, bucket],
    )
    const focus = state?.focus ?? null
    const data = useAnalyticsWindowData(window, filters, focus)
    const tools = useAnalyticsTools(window)
    const toolsPerBucket = useMemo(
        () => data.starts.map((_, i) => sum(tools.order.map((key) => tools.calls[key][i] ?? 0))),
        [data.starts, tools],
    )
    // The page's group stacks the chart too, unless the drawer is on one key of it.
    const group = useAtomValue(view.group)
    const stackDim = group !== "none" && focus?.dim !== group ? group : null
    const stackSplit = useAnalyticsSplit(
        stackDim ?? "agent",
        data.groups[stackDim ?? "agent"].order.slice(0, SPLIT_KEYS),
        window,
        filters,
        Boolean(stackDim) && (state?.metric === "cost" || state?.metric === "tokens"),
        focus,
    )
    if (!state) return null
    // The page of one agent breaks down by model only: by agent is one row, and tool calls carry
    // no agent, so they would count every agent's.
    const breakdownDim = view.lockedAgentId ? "model" : state.dim
    // Tool spans carry no agent or model, so a narrowed drawer cannot count them.
    const narrowed = Boolean(focus) || filters.agent.length > 0 || filters.model.length > 0
    const metric = narrowed && state.metric === "tools" ? "runs" : state.metric

    const values = data.overview.points.map((p, i) => pointValue(metric, p, toolsPerBucket[i]))
    const totals = data.overview.totals
    const totalTools = sum(toolsPerBucket)
    const tileValue = (m: AnalyticsMetric) => pointValue(m, {start: 0, ...totals}, totalTools)
    const labels = data.starts.map((s) => shortLabel(window, s))
    const fullLabels = data.starts.map((s) =>
        bucket === null ? fullLabel(window, s) : shortLabel(window, s),
    )
    const unit = bucketUnit(window)
    const present = values.filter((v): v is number => v !== null)
    const average = additive(metric)
        ? present.length
            ? sum(present) / values.length
            : 0
        : (tileValue(metric) ?? 0)

    const stackSource =
        !stackDim || !STACKABLE.includes(metric)
            ? null
            : metric === "runs"
              ? data.groups[stackDim].runs
              : // A failed split would stack the whole total as "Other"; chart the total alone.
                stackSplit.status.pending || stackSplit.status.error
                ? null
                : stackSplit[metric as "cost" | "tokens"]
    const stacked =
        stackDim && stackSource
            ? stackSeries(
                  stackSource,
                  values as number[],
                  groupKeyLabel(stackDim, agentName),
                  (key) => keyColor(stackDim, key),
                  data.groups[stackDim].order.length,
              )
            : null

    const title = bucket !== null ? fullLabel(pageWindow, pageStarts[bucket]) : rangeLabel
    const sub = t("observabilityUi.analytics.drawerSub", {
        view: t(UNIT_VIEW[unit as keyof typeof UNIT_VIEW]),
        runs: formatCount(totals.runs),
    })
    const focusName = focus ? (focus.dim === "agent" ? agentName(focus.key) : focus.key) : null
    const focusLabel = focus
        ? t(
              focus.dim === "agent"
                  ? "observabilityUi.analytics.filterAgent"
                  : "observabilityUi.analytics.filterModel",
              {names: focusName ?? ""},
          )
        : null
    // The reader's own filters: the locked agent is the page, not a filter.
    const pageChips = [
        readerFilters.agent.length
            ? t("observabilityUi.analytics.filterAgent", {
                  names: readerFilters.agent.map(agentName).join(", "),
              })
            : null,
        readerFilters.model.length
            ? t("observabilityUi.analytics.filterModel", {
                  names: readerFilters.model.join(", "),
              })
            : null,
    ].filter((c): c is string => Boolean(c))

    const go = (next: number) => setState({...state, bucket: next})

    return (
        <>
            <div className="flex items-center gap-3 px-5 pb-1 pt-4">
                {bucket !== null ? (
                    <div className="flex gap-0.5">
                        <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label={t("observabilityUi.analytics.previous")}
                            disabled={bucket <= 0}
                            onClick={() => go(bucket - 1)}
                        >
                            <CaretLeft />
                        </Button>
                        <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label={t("observabilityUi.analytics.next")}
                            disabled={bucket >= pageStarts.length - 1}
                            onClick={() => go(bucket + 1)}
                        >
                            <CaretRight />
                        </Button>
                    </div>
                ) : null}
                <div className="flex min-w-0 flex-1 items-baseline gap-2">
                    <SheetTitle className="shrink-0 text-title">
                        {focus && bucket === null ? focusName : title}
                    </SheetTitle>
                    <SheetDescription className="truncate text-meta text-muted-foreground">
                        {sub}
                    </SheetDescription>
                </div>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("observabilityUi.analytics.close")}
                    onClick={() => setState(null)}
                >
                    <X />
                </Button>
            </div>

            <div ref={scrollRef} className="ag-scroll-fade min-h-0 flex-1 overflow-y-auto">
                <div className="flex flex-col gap-4 px-5 py-4">
                    {pageChips.length || focusLabel ? (
                        <div className="flex flex-wrap gap-1.5">
                            {pageChips.map((chip) => (
                                <span
                                    key={chip}
                                    className="inline-flex h-6 items-center rounded-sm bg-secondary px-2 text-meta"
                                >
                                    {chip}
                                </span>
                            ))}
                            {focusLabel ? (
                                <span className="inline-flex h-6 items-center gap-1 rounded-sm bg-accent pl-2 pr-1 text-meta">
                                    {focusLabel}
                                    <button
                                        type="button"
                                        aria-label={t("observabilityUi.analytics.remove")}
                                        onClick={() =>
                                            setState({
                                                ...state,
                                                focus: null,
                                                dim: focus?.dim === "model" ? "model" : "agent",
                                            })
                                        }
                                        className="grid size-4 cursor-pointer place-items-center rounded-sm border-0 bg-transparent text-muted-foreground hover:text-foreground focus-ring"
                                    >
                                        <X size={10} />
                                    </button>
                                </span>
                            ) : null}
                            {/* The page of one agent has no Agent filter to apply. */}
                            {focus && !(focus.dim === "agent" && view.lockedAgentId) ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setFilters({...readerFilters, [focus.dim]: [focus.key]})
                                        setState(null)
                                    }}
                                    className="h-6 cursor-pointer border-0 bg-transparent px-1 text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                                >
                                    {t("observabilityUi.analytics.applyAsFilter")}
                                </button>
                            ) : null}
                        </div>
                    ) : null}

                    <div
                        className={cn(
                            "grid grid-cols-3 gap-1 rounded-lg bg-muted p-1",
                            narrowed ? "sm:grid-cols-5" : "sm:grid-cols-6",
                        )}
                    >
                        {/* Tool spans record no agent or model, so a narrowed drawer drops the tile. */}
                        {TILES.filter((m) => !(m === "tools" && narrowed)).map((m) => (
                            <button
                                key={m}
                                type="button"
                                onClick={() => setState({...state, metric: m})}
                                className={cn(
                                    // A control: row-double tall, its value at the label weight (TYPE-05).
                                    "box-border flex h-row-double min-w-0 cursor-pointer flex-col justify-center gap-0.5 rounded-md border-0 px-3 text-left disabled:cursor-default disabled:opacity-50",
                                    m === metric
                                        ? "bg-background shadow-raised"
                                        : "bg-transparent hover:bg-accent",
                                )}
                            >
                                <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
                                    <span
                                        className="size-1.5 shrink-0 rounded-xs"
                                        style={{background: analyticsColor(m)}}
                                    />
                                    <span className="truncate">{t(TILE_LABEL[m])}</span>
                                </span>
                                <span className="truncate text-label tabular-nums">
                                    {m === "tools"
                                        ? formatCount(totalTools)
                                        : formatMetric(m, tileValue(m))}
                                </span>
                            </button>
                        ))}
                    </div>

                    <section className="rounded-xl bg-muted px-4 py-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-label">
                                {t("observabilityUi.analytics.chartTitle", {
                                    metric: t(METRIC_LABEL[metric]),
                                    unit: unitLabel(unit),
                                })}
                            </span>
                            <span className="text-caption text-muted-foreground">
                                {bucket === null
                                    ? t("observabilityUi.analytics.clickToZoom")
                                    : t("observabilityUi.analytics.hoverForDetails")}
                            </span>
                        </div>
                        <TimeChart
                            kind={additive(metric) ? "bar" : "line"}
                            labels={labels}
                            series={
                                stacked ?? [
                                    {
                                        key: metric,
                                        label: t(METRIC_LABEL[metric]),
                                        color: analyticsColor(metric),
                                        values,
                                    },
                                ]
                            }
                            formatTick={(v) => formatMetric(metric, v, true)}
                            average={{
                                value: average,
                                label: additive(metric)
                                    ? t("observabilityUi.analytics.avgPerUnit", {
                                          value: formatMetric(metric, average, true),
                                          unit: unitLabel(unit),
                                      })
                                    : t("observabilityUi.analytics.avgValue", {
                                          value: formatMetric(metric, average, true),
                                      }),
                            }}
                            yMin={
                                metric === "success"
                                    ? Math.max(
                                          0,
                                          Math.floor((Math.min(...present, 100) - 5) / 10) * 10,
                                      )
                                    : undefined
                            }
                            yMax={metric === "success" ? 100 : undefined}
                            height={180}
                            className="mt-2"
                            hovered={hovered}
                            onHover={setHovered}
                            onSelect={
                                bucket === null ? (i) => setState({...state, bucket: i}) : undefined
                            }
                            tooltip={(i) => {
                                const p = data.overview.points[i]
                                const v = values[i]
                                const topModel = data.modelOrder
                                    .map((k) => ({k, n: data.modelRuns[k][i] ?? 0}))
                                    .sort((a, b) => b.n - a.n)[0]
                                const busiest = data.agentOrder
                                    .map((k) => ({k, n: data.agentRuns[k][i]}))
                                    .sort((a, b) => b.n - a.n)[0]
                                return (
                                    <ChartTooltipPanel
                                        title={fullLabels[i]}
                                        runs={t("observabilityUi.analytics.runsCount", {
                                            value: formatCount(p.runs),
                                        })}
                                        value={t("observabilityUi.analytics.tooltipMetric", {
                                            value: formatMetric(metric, v),
                                            metric: t(METRIC_LOWER[metric]),
                                        })}
                                        rows={stacked
                                            ?.filter((row) => (row.values[i] ?? 0) > 0)
                                            .sort((a, b) => (b.values[i] ?? 0) - (a.values[i] ?? 0))
                                            .map((row) => ({
                                                color: row.color,
                                                label: row.label,
                                                value: formatMetric(metric, row.values[i]),
                                                share: sharePercent(row.values[i] ?? 0, v ?? 0),
                                            }))}
                                        facts={[
                                            {
                                                label: t("observabilityUi.analytics.vsAverage"),
                                                value:
                                                    v !== null && average
                                                        ? `${v >= average ? "+" : ""}${Math.round(((v - average) / average) * 100)}%`
                                                        : "—",
                                            },
                                            metric === "cost"
                                                ? {
                                                      label: t(
                                                          "observabilityUi.analytics.factAvgCost",
                                                      ),
                                                      value: formatMoney(
                                                          p.runs ? p.cost / p.runs : null,
                                                      ),
                                                  }
                                                : {
                                                      label: t(
                                                          "observabilityUi.analytics.factCost",
                                                      ),
                                                      value: formatMoney(p.cost),
                                                  },
                                            {
                                                label: t(
                                                    "observabilityUi.analytics.factFailedRuns",
                                                ),
                                                value: formatCount(p.failed),
                                            },
                                            ...(focus?.dim === "model"
                                                ? []
                                                : [
                                                      {
                                                          label: t(
                                                              "observabilityUi.analytics.mostUsedModel",
                                                          ),
                                                          value: topModel?.n ? topModel.k : "—",
                                                      },
                                                  ]),
                                            {
                                                label: t(
                                                    "observabilityUi.analytics.factBusiestAgent",
                                                ),
                                                value: busiest?.n ? agentName(busiest.k) : "—",
                                            },
                                        ]}
                                    />
                                )
                            }}
                        />
                    </section>

                    <DrawerBreakdown
                        data={data}
                        window={window}
                        filters={filters}
                        focus={focus}
                        dim={breakdownDim}
                        dims={view.lockedAgentId ? LOCKED_AGENT_DIMS : undefined}
                        metric={metric}
                        agentName={agentName}
                        keyColor={keyColor}
                        tools={tools}
                        unit={unit}
                        onDim={(dim) => setState({...state, dim})}
                        onDrill={(next, dim) => setState({...state, focus: next, dim})}
                    />

                    <DrawerRuns
                        key={`${window.oldest}-${focus?.dim ?? ""}-${focus?.key ?? ""}`}
                        window={window}
                        filters={filters}
                        focus={focus}
                        total={totals.runs}
                        failed={totals.failed}
                        averageCost={
                            data.status.overview.pending
                                ? null
                                : totals.runs
                                  ? totals.cost / totals.runs
                                  : 0
                        }
                        failedOnly={state.failedOnly}
                        onFailedOnly={(failedOnly) => setState({...state, failedOnly})}
                        agentName={agentName}
                        showDate={window.newest - window.oldest > 24 * 60 * 60_000}
                        onOpenTrace={onOpenTrace}
                    />
                </div>
            </div>
        </>
    )
}
