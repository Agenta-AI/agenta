import {useState} from "react"

import {useT} from "@agenta/i18n"
import columnsCatalog from "@agenta/i18n/catalogs/observabilityUi.columns"
import {Checkbox, Input} from "@agenta/ui/ui"
import {MagnifyingGlass} from "@phosphor-icons/react"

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

const SectionHead = ({label, note}: {label: string; note: string}) => (
    <div className="flex h-7 items-center justify-between gap-2 px-2 text-meta text-muted-foreground">
        <span>{label}</span>
        <span className="truncate">{note}</span>
    </div>
)

/**
 * The traces table's columns, for the Display menu and the gear: the trace columns, the
 * Evaluators summary, and an own column for each evaluator on the loaded rows. Changes apply at
 * once.
 */
export const TracesColumnsPanel = ({
    evaluatorSlugs,
    hidden,
    onHide,
}: {
    evaluatorSlugs: readonly string[]
    hidden: ReadonlySet<string>
    onHide: (key: string, hidden: boolean) => void
}) => {
    const t = useT(columnsCatalog)
    const [query, setQuery] = useState("")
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
                <Checkbox checked={shown} onCheckedChange={() => onHide(row.key, shown)} />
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
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
                {traceRows.length > 0 ? (
                    <>
                        <SectionHead
                            label={t("observabilityUi.columns.sectionTrace")}
                            note={t("observabilityUi.columns.nameAlwaysShown")}
                        />
                        {traceRows.map(renderRow)}
                    </>
                ) : null}
                {evaluatorRows.length > 0 ? (
                    <>
                        <SectionHead
                            label={t("observabilityUi.columns.evaluators")}
                            note={t("observabilityUi.columns.evaluatorsOnRows", {
                                count: evaluatorSlugs.length,
                            })}
                        />
                        {evaluatorRows.map(renderRow)}
                    </>
                ) : null}
            </div>
        </div>
    )
}

export default TracesColumnsPanel
