import type {ReactNode, Ref} from "react"

/**
 * One column of the frame. The label is the consumer's — this package never learns what an
 * automation or a session is, only that a list has columns of some width in some order.
 */
/**
 * Column widths for a list. The first column takes all the free width; the others are fixed, so
 * they sit together at the row's right end instead of spreading across it.
 */
export const LIST_COLUMN_WIDTH = {
    /** The first column: the Mark, the title and the meta line. */
    primary: "minmax(160px,1fr)",
    /** A short value: a status, an owner, a count. */
    secondary: "112px",
    /** A name: an agent, a source. */
    name: "176px",
    /** A time: "6d ago", "Never". */
    time: "88px",
    /** A time on a phone, right-aligned against the menu. */
    timeCompact: "56px",
    /** The row menu. */
    actions: "24px",
    /** The row menu with one icon control beside it. */
    actionsWide: "52px",
} as const

/** The narrowest card in a grid view of a list with descriptions (agents, automations, skills). */
export const LIST_CARD_MIN_WIDTH = 300

export interface ListTableColumn {
    key: string
    /** Header text. Set `srOnly` when the column carries controls rather than a heading. */
    label: string
    srOnly?: boolean
    /**
     * A CSS grid track: `"minmax(140px,2fr)"`, `"24px"`, `"1fr"`. `minmax`/`fr` rather than
     * fixed widths, because a fixed column among flexible siblings hands all the surplus to
     * its neighbours and the table looks unevenly spaced at every width but one.
     */
    width: string
    /**
     * Extra classes on the HEADER cell — in practice the alignment, for a column whose body cells
     * are not left-aligned. The header has to follow the cells or the two read as different
     * columns.
     */
    headerClassName?: string
    /**
     * False keeps the column out of the column visibility menu. Control columns (`srOnly`) are
     * never offered there either.
     */
    hideable?: boolean
}

/**
 * One column of a CSV export. Separate from {@link ListTableColumn} because a cell draws a
 * React node and a CSV field needs the plain value under it.
 */
export interface ListTableCsvColumn<Row> {
    /** The header in the first line of the file. */
    label: string
    value: (row: Row) => string | number | boolean | null | undefined
}

/**
 * A run of rows under one heading. `label: null` is the ungrouped case — the frame draws no
 * heading at all, so a list with grouping switched off is byte-for-byte the list without it.
 * A node label (a switch) must not sit in a folding heading, which is itself a button.
 */
export interface ListTableGroup<Row> {
    key: string
    label: ReactNode | null
    rows: Row[]
    /** The number beside the label under `showGroupCount`. `rows.length` by default; set it when rows are paged. */
    count?: number
}

/** How the rows are drawn: cells under a column header, or cards in a grid. */
export type ListTableView = "list" | "grid"

/**
 * The view and what draws it, tied together: asking for cards without saying what is in one
 * is a type error, not a grid of empty tiles.
 */
export type ListTableViewProps<Row> =
    | {
          /**
           * Same groups, same headings, same open and collapse — cards instead of rows.
           * `"list"` by default, so a consumer that never asks for cards never sees them.
           */
          view?: "list"
          renderCard?: (row: Row) => ReactNode
      }
    | {
          view: "grid"
          /**
           * A card's CONTENTS. The frame owns the tile — border, radius, padding, hover, the
           * open affordance — the way it owns a row's, so a consumer draws what is inside it
           * and nothing else.
           */
          renderCard: (row: Row) => ReactNode
      }

export type ListTableProps<Row> = ListTableBaseProps<Row> & ListTableViewProps<Row>

/**
 * Row selection, opt in. The frame draws a checkbox column first, a select-all checkbox in the
 * header, and while anything is selected an "N selected" bar in place of the column names, with
 * the consumer's bulk actions. The selection is the consumer's state: the frame only reports
 * what the reader ticked, by `rowKey`.
 *
 * The checkbox column is the list view's only; `markAsCheckbox` selects in both views.
 */
export interface ListTableSelection<Row> {
    selectedKeys: ReadonlySet<string>
    onChange: (next: Set<string>) => void
    /** False for a row that cannot be selected (no checkbox). All rows by default. */
    canSelect?: (row: Row) => boolean
    /** The checkbox's accessible name, for example `Select ${row.name}`. */
    rowLabel: (row: Row) => string
    /** Drawn at the right of the "N selected" bar: Archive, Delete, Export. */
    bulkActions?: (selectedKeys: ReadonlySet<string>) => ReactNode
    /**
     * The row's Mark is its checkbox, in the list and the grid: wrap the Mark in
     * `ListTableSelectMark`. No checkbox column and no header bar; the caller draws
     * `ListTableSelectionToolbar` in place of its toolbar.
     */
    markAsCheckbox?: boolean
}

export interface ListTableBaseProps<Row> {
    /** The list view's columns. The grid view ignores them — a card has no columns. */
    columns: ListTableColumn[]
    groups: ListTableGroup<Row>[]
    /** Stable per row — the frame keys on it and reports it back for collapse and clicks. */
    rowKey: (row: Row) => string
    /** The cells, in column order. The frame owns the grid; the consumer owns what is in it. */
    renderRow: (row: Row) => ReactNode
    /**
     * The narrowest a card gets before the grid drops a column. Container-driven
     * (`auto-fill`), not breakpoint-driven: the same list sits in a phone, a pane and a page,
     * and only its own width says how many cards fit.
     */
    cardMinWidth?: number
    /** A card is a soft fill, or an outline on the page surface. Default: "fill". */
    cardLook?: "fill" | "outline"
    /**
     * Drawn at a group heading's right edge, in both views — a per-group action ("Update 2
     * skills"). A sibling of the collapse button, never inside it.
     */
    groupActions?: (group: ListTableGroup<Row>) => ReactNode
    /** Opening a row. Absent ⇒ rows are not clickable and take no focus. */
    onOpenRow?: (row: Row) => void
    /** With `onOpenRow`: false for a row that does not open (no pointer, no focus). All open by default. */
    canOpenRow?: (row: Row) => boolean
    /** Wrap the finished row element (a `ContextMenuTrigger asChild`, say). Identity by default. */
    wrapRow?: (row: Row, rowNode: ReactNode) => ReactNode
    /**
     * Below this the table scrolls sideways rather than crushing its columns. In px; the frame
     * owns the horizontal scroller so a consumer cannot forget one.
     */
    minWidth?: number
    /** Collapsed group keys. Absent ⇒ headings are labels, not buttons. */
    collapsedKeys?: ReadonlySet<string>
    onToggleGroup?: (key: string) => void
    /**
     * Rows are still on their way. The frame draws its own skeleton in the real columns rather
     * than a spinner, so the list arrives into the shape it was already occupying.
     */
    loading?: boolean
    skeletonRows?: number
    /** Skeleton shape: `mark` draws a 32px Mark and two lines in the first cell, `heading` a group heading bar. */
    skeleton?: {mark?: boolean; heading?: boolean}
    /** Drawn in place of the rows when every group is empty. */
    empty?: ReactNode
    /**
     * Pin the header row to the top of the page's scroller.
     *
     * Costs the frame its own horizontal scroller: `overflow-x: auto` makes this box a scrollport
     * in BOTH axes, and a `sticky` header inside one with no vertical range never moves. The page
     * scroller absorbs the overflow instead, so a table wider than the viewport scrolls the column
     * beside it rather than only itself.
     */
    stickyHeader?: boolean
    /**
     * The first rows start right under the sticky header's line, with no 4 px of padding above
     * them. For a list whose design draws them flush (the Sessions and Agents tables, A02, A03).
     */
    flushFirstRows?: boolean
    /**
     * Keep the column names for screen readers only. True by default: show them with `false`. For a list whose surroundings already say
     * what the rows are — a tab named "Sessions" over a single-column list — where a header row
     * only repeats the tab. Ignored with `selection`, whose controls live in the header row.
     */
    hideHeader?: boolean
    /**
     * Row rhythm. `compact` is for the long lists — a sessions page runs to hundreds of rows, and
     * 13px above and below each one is a screen of air per hundred. The default suits a list a
     * reader scans once.
     */
    density?: "default" | "compact"
    /**
     * The group heading's caret: `fill` (default) is the filled caret that turns; `chevron` is the
     * light down chevron the agent pages draw (A02), turned to the right when collapsed.
     */
    groupCaret?: "fill" | "chevron"
    /** Show each group's row count beside its label. */
    showGroupCount?: boolean
    /** Extra classes for each list row, merged over its defaults (the Agents list, A03). */
    rowClassName?: string
    /** Extra classes for the column header row, merged over its defaults. */
    headerClassName?: string
    /** Rows and cards to flash once (just created): a `selected` fill that fades out. */
    flashKeys?: ReadonlySet<string>
    /** Row selection with a select-all and a bulk bar. Absent ⇒ no checkbox column. */
    selection?: ListTableSelection<Row>
    /** The frame's outer box: `useListTableFits` measures it. */
    ref?: Ref<HTMLDivElement>
    className?: string
}
