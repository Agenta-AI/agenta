import type {ValueShape} from "@agenta/shared/utils"
import {
    DEFAULT_TABLE_VIEW,
    parseTableView,
    setTableColumnsHidden,
    tableHiddenKeys,
    type TableDensity,
    type TableView,
} from "@agenta/ui/table"

import type {ScenarioColumn, ScenarioColumnModel, ScenarioFieldColumn} from "./scenarioTableColumns"

/**
 * How one user sees the Scenarios table of one run: the shared table view, the label column and
 * the order by failures. `order` holds test case and output columns and evaluators.
 */
export interface ScenarioView extends TableView {
    /** The label column's key; null for no label column; absent for the default. */
    label?: string | null
    orderByFailures: boolean
}

export const DEFAULT_SCENARIO_VIEW: ScenarioView = {...DEFAULT_TABLE_VIEW, orderByFailures: false}

/** Where the view of one run is kept in this browser. */
export const scenarioViewKey = (runId: string) => `agenta:evaluation-run:scenario-view:${runId}`

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

/** A saved view, checked field by field: anything unknown takes the default. */
export function parseScenarioView(raw: unknown): ScenarioView {
    if (!isRecord(raw)) return DEFAULT_SCENARIO_VIEW
    return {
        ...parseTableView(raw),
        ...(raw.label === null || typeof raw.label === "string" ? {label: raw.label} : {}),
        orderByFailures: raw.orderByFailures === true,
    }
}

const LONG_TEXT: ReadonlySet<ValueShape | null> = new Set(["text-long", "markdown"])

/** True for a column Compact hides by default: long text and the app output. */
const compactHides = (column: ScenarioFieldColumn) =>
    column.section === "output" || LONG_TEXT.has(column.shape)

/**
 * The columns hidden by default: text metrics (reasons and JSON outputs), and in Compact the
 * long text and output columns.
 */
export function defaultHiddenKeys(model: ScenarioColumnModel, density: TableDensity): Set<string> {
    const hidden = new Set<string>()
    for (const group of model.evaluators) {
        for (const column of group.columns) {
            if (column.metricKind === "text") hidden.add(column.key)
        }
    }
    if (density === "compact") {
        for (const column of model.fields) if (compactHides(column)) hidden.add(column.key)
    }
    return hidden
}

/** The hidden columns: the defaults, with the user's changes. */
export function hiddenKeys(
    model: ScenarioColumnModel,
    view: Pick<ScenarioView, "density" | "hide" | "show">,
): Set<string> {
    return tableHiddenKeys(defaultHiddenKeys(model, view.density), view)
}

/** Hide or show columns: a change to a default is kept, a change back to it is dropped. */
export function setColumnsHidden(
    view: ScenarioView,
    model: ScenarioColumnModel,
    keys: readonly string[],
    hidden: boolean,
): ScenarioView {
    return setTableColumnsHidden(view, defaultHiddenKeys(model, view.density), keys, hidden)
}

/**
 * A new density. Its widths differ, so the user's widths go, and the columns Compact hides by
 * default follow the new density again.
 */
export function withDensity(
    view: ScenarioView,
    model: ScenarioColumnModel,
    density: TableDensity,
): ScenarioView {
    const follow = new Set(model.fields.filter(compactHides).map((column) => column.key))
    return {
        ...view,
        density,
        widths: {},
        hide: view.hide.filter((key) => !follow.has(key)),
        show: view.show.filter((key) => !follow.has(key)),
    }
}

/** The label column: the user's pick, else the first short text column of the test case. */
export function labelColumnKey(model: ScenarioColumnModel, view: ScenarioView): string | null {
    if (view.label === null) return null
    const testcase = model.fields.filter((column) => column.section === "testcase")
    if (view.label !== undefined && testcase.some((column) => column.key === view.label)) {
        return view.label
    }
    return testcase.find((column) => column.shape === "text-short")?.key ?? null
}

/** Items in the user's order; items the order does not name follow in their own order. */
export function orderedByKeys<T extends {key: string}>(items: readonly T[], order: string[]): T[] {
    const position = new Map(order.map((key, index) => [key, index]))
    const named = items
        .filter((item) => position.has(item.key))
        .sort((a, b) => (position.get(a.key) ?? 0) - (position.get(b.key) ?? 0))
    return [...named, ...items.filter((item) => !position.has(item.key))]
}

/** Move one key before another in the order of a list of keys. */
export function moveKey(keys: readonly string[], key: string, before: string): string[] {
    if (key === before) return [...keys]
    const rest = keys.filter((item) => item !== key)
    const index = rest.indexOf(before)
    if (index < 0) return [...rest, key]
    return [...rest.slice(0, index), key, ...rest.slice(index)]
}

/** The width of a column before the user drags it, in px. */
export function defaultColumnWidth(column: ScenarioColumn, density: TableDensity): number {
    const compact = density === "compact"
    if (column.type === "metric") return 96
    if (column.type === "evaluator") {
        switch (column.metricKind) {
            case "binary":
            case "numeric":
                return compact ? 64 : 80
            case "text":
                return compact ? 220 : 260
            default:
                return compact ? 96 : 120
        }
    }
    if (column.section === "output") return 280
    switch (column.shape) {
        case "number":
        case "boolean":
            return 96
        case "text-short":
        case "url":
        case null:
            return 160
        default:
            return 240
    }
}

/** The lead columns' widths, in px: number, status (wider when a row shows a word), label. */
export const LEAD_WIDTH = {
    index: 40,
    status: 28,
    statusWithWord: 96,
    run: 160,
    annotate: 104,
    label: {compact: 220, comfortable: 240},
    /** The widest the pinned label column gets, so the pinned columns never cover the table. */
    labelMax: 400,
} as const
