import {useId, useRef, useState, type ReactNode} from "react"

import {harnessMetaFor} from "@agenta/entity-ui/harness-meta"
import {useT} from "@agenta/i18n"
import valueViewCatalog from "@agenta/i18n/catalogs/chat.valueView"
import drawerCatalog from "@agenta/i18n/catalogs/observabilityUi.traceDrawer"
import {
    formattedSpanCostAtomFamily,
    formattedSpanLatencyAtomFamily,
    formattedSpanTokensAtomFamily,
    getCost,
    getSpanModelInfo,
    getTokenBreakdown,
    getTokens,
    spanEndTimeAtomFamily,
    spanStartTimeAtomFamily,
} from "@agenta/observability"
import type {SpanModelInfo, TraceSpanNode} from "@agenta/observability"
import {TokenBreakdownList} from "@agenta/ui/components/presentational"
import {cn, HoverCard, HoverCardContent, HoverCardTrigger} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import {RunningLatency} from "../trace/TraceRow"

import {isSpanRunning} from "./spanRunning"

const Cell = ({label, children}: {label: string; children: ReactNode}) => (
    <div className="flex min-w-0 flex-col gap-0.5">
        <dt className="text-meta text-muted-foreground">{label}</dt>
        <dd className="m-0 min-w-0 break-words text-label">{children}</dd>
    </div>
)

/**
 * A one-line value with a dotted underline that opens `content` in a card. A mouse opens it on
 * hover; a tap or click toggles it, and a tap outside closes it, so touch screens reach it too.
 * Screen readers get the same content as the button's description.
 */
const HoverValue = ({
    value,
    content,
    contentClassName,
    align = "start",
    testId,
}: {
    value: ReactNode
    content: ReactNode
    contentClassName?: string
    align?: "start" | "end"
    testId: string
}) => {
    const [open, setOpen] = useState(false)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const descriptionId = useId()
    return (
        <>
            <HoverCard open={open} onOpenChange={setOpen} openDelay={300} closeDelay={100}>
                <HoverCardTrigger asChild>
                    <button
                        ref={triggerRef}
                        type="button"
                        data-testid={testId}
                        aria-expanded={open}
                        aria-describedby={descriptionId}
                        onClick={() => setOpen((current) => !current)}
                        className="block max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left text-label text-foreground underline decoration-muted-foreground decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        {value}
                    </button>
                </HoverCardTrigger>
                <HoverCardContent
                    align={align}
                    collisionPadding={8}
                    className={contentClassName}
                    // A tap on the trigger is "outside" the card; let its click toggle instead.
                    onPointerDownOutside={(event) => {
                        if (triggerRef.current?.contains(event.target as Node)) {
                            event.preventDefault()
                        }
                    }}
                >
                    {content}
                </HoverCardContent>
            </HoverCard>
            <span id={descriptionId} className="sr-only">
                {content}
            </span>
        </>
    )
}

/** The model's hover card: the full name, then provider, harness and thinking level when known. */
const ModelDetails = ({info}: {info: SpanModelInfo}) => {
    const t = useT(drawerCatalog)
    const rows = [
        {id: "provider", name: t("observabilityUi.traceDrawer.provider"), value: info.provider},
        {
            id: "harness",
            name: t("observabilityUi.traceDrawer.harness"),
            value: info.harness ? harnessMetaFor(info.harness).label : null,
        },
        {id: "thinking", name: t("observabilityUi.traceDrawer.thinking"), value: info.thinking},
    ].filter((row): row is {id: string; name: string; value: string} => Boolean(row.value))

    return (
        <div>
            <div
                className={cn(
                    "px-3 py-2.5",
                    rows.length > 0 && "border-0 border-b border-solid border-border-muted",
                )}
            >
                <div className="text-meta font-medium text-muted-foreground">
                    {t("observabilityUi.traceDrawer.model")}
                </div>
                <div className="break-words text-label text-foreground">{info.model}</div>
            </div>
            {rows.length > 0 ? (
                <div className="flex flex-col px-3 pb-2 pt-1.5">
                    {rows.map((row) => (
                        <div key={row.id} className="flex min-h-6 items-center gap-2 py-1">
                            <span className="w-[76px] shrink-0 text-meta text-muted-foreground">
                                {row.name}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-code-sm text-muted-foreground">
                                {row.value}
                            </span>
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    )
}

/**
 * The span's numbers in the side panel: label over value, two columns. The model shows when the
 * span has one, and its hover card lists the provider, harness and thinking level. Tokens show
 * the short total, and its hover card holds the shared `TokenBreakdownList` (input, cache read,
 * cache write, output). A span with no cost or tokens draws no cell for them, and a running span
 * shows "Running" and no end.
 */
const SpanMetricsGrid = ({span}: {span: TraceSpanNode}) => {
    const t = useT(drawerCatalog, valueViewCatalog)
    const latency = useAtomValue(formattedSpanLatencyAtomFamily(span))
    const cost = useAtomValue(formattedSpanCostAtomFamily(span))
    const tokens = useAtomValue(formattedSpanTokensAtomFamily(span))
    const start = useAtomValue(spanStartTimeAtomFamily(span))
    const end = useAtomValue(spanEndTimeAtomFamily(span))

    const running = isSpanRunning(span)
    const failed = span.status_code === "STATUS_CODE_ERROR"
    const breakdown = getTokenBreakdown(span)
    const hasTokens = getTokens(span) != null
    const modelInfo = getSpanModelInfo(span)

    return (
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3" data-testid="span-metrics-grid">
            <Cell label={t("observabilityUi.traceDrawer.type")}>{span.span_type ?? "—"}</Cell>
            <Cell label={t("observabilityUi.traceDrawer.status")}>
                <span className={cn(failed && "text-destructive", running && "text-info")}>
                    {running
                        ? t("chat.valueView.running")
                        : failed
                          ? t("observabilityUi.traceDrawer.statusError")
                          : t("observabilityUi.traceDrawer.statusSuccess")}
                </span>
                {span.status_message ? (
                    <span className="block text-meta font-normal text-muted-foreground">
                        {span.status_message}
                    </span>
                ) : null}
            </Cell>
            {modelInfo ? (
                <Cell label={t("observabilityUi.traceDrawer.model")}>
                    <HoverValue
                        testId="span-model"
                        value={modelInfo.model}
                        content={<ModelDetails info={modelInfo} />}
                        contentClassName="w-[300px] p-0"
                    />
                </Cell>
            ) : null}
            {hasTokens ? (
                <Cell label={t("observabilityUi.traceDrawer.tokens")}>
                    {breakdown ? (
                        <HoverValue
                            testId="span-tokens"
                            align="end"
                            value={tokens}
                            content={<TokenBreakdownList breakdown={breakdown} />}
                            contentClassName="w-auto px-3 py-2 text-label"
                        />
                    ) : (
                        tokens
                    )}
                </Cell>
            ) : null}
            <Cell label={t("observabilityUi.traceDrawer.latency")}>
                {running ? <RunningLatency /> : latency}
            </Cell>
            {getCost(span) != null ? (
                <Cell label={t("observabilityUi.traceDrawer.cost")}>{cost}</Cell>
            ) : null}
            <Cell label={t("observabilityUi.traceDrawer.start")}>{start}</Cell>
            {running ? null : <Cell label={t("observabilityUi.traceDrawer.end")}>{end}</Cell>}
        </dl>
    )
}

export default SpanMetricsGrid
