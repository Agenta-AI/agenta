import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import columnsCatalog from "@agenta/i18n/catalogs/observabilityUi.columns"
import uiTableCatalog from "@agenta/i18n/catalogs/ui.table"
import {Button, Checkbox, CollapseCaret, Input} from "@agenta/ui/ui"
import {ArrowCounterClockwise, MagnifyingGlass} from "@phosphor-icons/react"

import {
    EVALUATOR_SUMMARY_KEY,
    ownEvaluatorKey,
    TRACE_FIELD_KEYS,
    type TraceFieldKey,
} from "./tracesView"

const FIELD_LABEL = {
    key: "observabilityUi.columns.id",
    span_type: "observabilityUi.columns.spanType",
    inputs: "observabilityUi.columns.inputs",
    outputs: "observabilityUi.columns.outputs",
    duration: "observabilityUi.columns.duration",
    cost: "observabilityUi.columns.cost",
    usage: "observabilityUi.columns.usage",
    timestamp: "observabilityUi.columns.timestamp",
    status: "observabilityUi.columns.status",
} as const satisfies Record<TraceFieldKey, string>

interface PanelRow {
    key: string
    label: string
    hint?: string
}

type Section = "trace" | "evaluators"
const SECTIONS: readonly Section[] = ["trace", "evaluators"]

const SectionHead = ({
    label,
    note,
    open,
    onToggle,
}: {
    label: string
    note: string
    open: boolean
    onToggle: () => void
}) => (
    <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={onToggle}
        className="w-full justify-start gap-1 px-2 text-meta font-normal text-muted-foreground"
    >
        <CollapseCaret open={open} />
        <span>{label}</span>
        <span className="ml-auto truncate">{note}</span>
    </Button>
)

/**
 * The traces table's columns, for the Display menu and the gear: the trace columns, the
 * Evaluators summary, and an own column for each evaluator on the loaded rows. Changes apply at
 * once. Like the old column tree, it can expand, collapse, show or hide everything, and reset
 * the layout (hidden columns and widths).
 */
export const TracesColumnsPanel = ({
    evaluatorSlugs,
    hidden,
    onHide,
    onResetLayout,
    onClose,
}: {
    evaluatorSlugs: readonly string[]
    hidden: ReadonlySet<string>
    onHide: (keys: string[], hidden: boolean) => void
    onResetLayout: () => void
    /** The gear's popover passes it; the Display menu closes on its own. */
    onClose?: () => void
}) => {
    const t = useT(columnsCatalog, uiTableCatalog, commonCatalog)
    const [query, setQuery] = useState("")
    const [open, setOpen] = useState<ReadonlySet<Section>>(() => new Set(SECTIONS))
    const toggle = (section: Section) =>
        setOpen((current) => {
            const next = new Set(current)
            if (!next.delete(section)) next.add(section)
            return next
        })
    const allKeys = [
        ...TRACE_FIELD_KEYS,
        EVALUATOR_SUMMARY_KEY,
        ...evaluatorSlugs.map(ownEvaluatorKey),
    ]
    const match = (row: PanelRow) => row.label.toLowerCase().includes(query.trim().toLowerCase())

    const traceRows = TRACE_FIELD_KEYS.map((key) => ({key, label: t(FIELD_LABEL[key])})).filter(
        match,
    )
    const evaluatorRows: PanelRow[] = [
        {
            key: EVALUATOR_SUMMARY_KEY,
            label: t("observabilityUi.columns.evaluatorsSummary"),
            hint: t("observabilityUi.columns.evaluatorsSummaryHint"),
        },
        ...evaluatorSlugs.map((slug) => ({
            key: ownEvaluatorKey(slug),
            label: slug,
            hint: t("observabilityUi.columns.ownColumn"),
        })),
    ].filter(match)

    const renderRow = (row: PanelRow) => {
        const shown = !hidden.has(row.key)
        return (
            <label
                key={row.key}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-body-sm hover:bg-accent"
            >
                <Checkbox checked={shown} onCheckedChange={() => onHide([row.key], shown)} />
                <span className="min-w-0 flex-1 truncate" title={row.label}>
                    {row.label}
                </span>
                {row.hint ? (
                    <span className="shrink-0 text-meta text-muted-foreground">{row.hint}</span>
                ) : null}
            </label>
        )
    }

    return (
        <div className="flex max-h-140 min-h-0 flex-col">
            <div className="flex items-center gap-2 border-0 border-b border-solid border-border-muted p-1">
                <MagnifyingGlass aria-hidden size={14} className="ml-2 text-muted-foreground" />
                <Input
                    variant="ghost"
                    size="sm"
                    value={query}
                    placeholder={t("observabilityUi.columns.findColumn")}
                    aria-label={t("observabilityUi.columns.findColumn")}
                    // The menu reads typed letters to jump between items; the field keeps them.
                    onKeyDown={(event) => event.stopPropagation()}
                    onChange={(event) => setQuery(event.target.value)}
                />
            </div>
            <div className="flex flex-wrap gap-1.5 border-0 border-b border-solid border-border-muted p-2">
                <Button variant="outline" size="sm" onClick={() => setOpen(new Set(SECTIONS))}>
                    {t("ui.table.expandAll")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setOpen(new Set())}>
                    {t("ui.table.collapseAll")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => onHide(allKeys, false)}>
                    {t("ui.table.showAll")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => onHide(allKeys, true)}>
                    {t("ui.table.hideAll")}
                </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
                {traceRows.length > 0 ? (
                    <>
                        <SectionHead
                            label={t("observabilityUi.columns.sectionTrace")}
                            note={t("observabilityUi.columns.nameAlwaysShown")}
                            open={open.has("trace")}
                            onToggle={() => toggle("trace")}
                        />
                        {open.has("trace") ? traceRows.map(renderRow) : null}
                    </>
                ) : null}
                {evaluatorRows.length > 0 ? (
                    <>
                        <SectionHead
                            label={t("observabilityUi.columns.evaluators")}
                            note={t("observabilityUi.columns.evaluatorsOnRows", {
                                count: evaluatorSlugs.length,
                            })}
                            open={open.has("evaluators")}
                            onToggle={() => toggle("evaluators")}
                        />
                        {open.has("evaluators") ? evaluatorRows.map(renderRow) : null}
                    </>
                ) : null}
            </div>
            <div className="flex items-center justify-between border-0 border-t border-solid border-border-muted p-1">
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                        onResetLayout()
                        setQuery("")
                        setOpen(new Set(SECTIONS))
                    }}
                >
                    <ArrowCounterClockwise size={14} aria-hidden />
                    {t("ui.table.resetLayout")}
                </Button>
                {onClose ? (
                    <Button size="sm" variant="ghost" onClick={onClose}>
                        {t("common.close")}
                    </Button>
                ) : null}
            </div>
        </div>
    )
}

export default TracesColumnsPanel
