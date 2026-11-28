export type TableDensity = "compact" | "comfortable"
export type TableRowHeight = "short" | "tall"

/**
 * How one user sees one table. Hidden columns are kept as changes to the defaults, because the
 * defaults can depend on data that arrives after the view is read.
 */
export interface TableView {
    density: TableDensity
    rowHeight: TableRowHeight
    /** Columns the user hid that show by default. */
    hide: string[]
    /** Columns the user showed that are hidden by default. */
    show: string[]
    /** Column keys in the user's order. */
    order: string[]
    /** Widths the user set, in px, by column key. */
    widths: Record<string, number>
}

export const DEFAULT_TABLE_VIEW: TableView = {
    density: "compact",
    rowHeight: "short",
    hide: [],
    show: [],
    order: [],
    widths: {},
}

/** Row heights in px. */
export const TABLE_ROW_HEIGHT: Record<TableRowHeight, number> = {short: 36, tall: 72}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []

/** The shared fields of a saved view, checked field by field: anything unknown takes the default. */
export function parseTableView(raw: unknown): TableView {
    if (!isRecord(raw)) return DEFAULT_TABLE_VIEW
    const widths = isRecord(raw.widths)
        ? Object.fromEntries(
              Object.entries(raw.widths).filter(
                  (entry): entry is [string, number] =>
                      typeof entry[1] === "number" && entry[1] > 0,
              ),
          )
        : {}
    return {
        density: raw.density === "comfortable" ? "comfortable" : "compact",
        rowHeight: raw.rowHeight === "tall" ? "tall" : "short",
        hide: strings(raw.hide),
        show: strings(raw.show),
        order: strings(raw.order),
        widths,
    }
}

/** The hidden columns: the defaults, with the user's changes. */
export function tableHiddenKeys(
    defaults: ReadonlySet<string>,
    view: Pick<TableView, "hide" | "show">,
): Set<string> {
    const hidden = new Set(defaults)
    for (const key of view.show) hidden.delete(key)
    for (const key of view.hide) hidden.add(key)
    return hidden
}

/** Hide or show columns: a change to a default is kept, a change back to it is dropped. */
export function setTableColumnsHidden<V extends TableView>(
    view: V,
    defaults: ReadonlySet<string>,
    keys: readonly string[],
    hidden: boolean,
): V {
    const hide = new Set(view.hide)
    const show = new Set(view.show)
    for (const key of keys) {
        hide.delete(key)
        show.delete(key)
        if (hidden && !defaults.has(key)) hide.add(key)
        if (!hidden && defaults.has(key)) show.add(key)
    }
    return {...view, hide: [...hide], show: [...show]}
}
