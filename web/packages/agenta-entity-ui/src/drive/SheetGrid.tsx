import {memo, useState, type MouseEvent, type ReactNode} from "react"

import {formatNumber, useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"

import {columnName, encodeCell, tableWidth, type CellBox, type CellOrigin} from "./cellAddress"
import type {CellSelection} from "./spreadsheetComments"
import type {Sheet, SheetCell} from "./workbook"

// One huge cell would otherwise widen its column past every other column.
const CELL_CHAR_CAP = 500
const capText = (text: string): string =>
    text.length > CELL_CHAR_CAP ? `${text.slice(0, CELL_CHAR_CAP)}…` : text

const range = (n: number) => Array.from({length: n}, (_, i) => i)

const PreviewCell = ({cell}: {cell: SheetCell}) => {
    const t = useT(drivePreviewCatalog)
    return "value" in cell ? (
        <>{capText(cell.value)}</>
    ) : (
        <span
            className="italic text-muted-foreground"
            title={t("entityUi.drivePreview.formulaNoValue")}
        >
            {capText(cell.formula)}
        </span>
    )
}

/** The picked cell: its address, and its formula or its stored value. */
const FormulaBar = ({address, cell}: {address: string; cell: SheetCell | undefined}) => (
    <div className="box-border flex h-8 shrink-0 items-center gap-2 border-0 border-b border-solid border-border-muted px-4 text-meta font-normal text-muted-foreground">
        <span className="shrink-0 font-mono text-code font-medium text-foreground">{address}</span>
        <span className="min-w-0 truncate">
            {!cell ? "" : "value" in cell ? (cell.formula ?? cell.raw ?? cell.value) : cell.formula}
        </span>
    </div>
)

// 16px of text, 4px above and below, and the line: every row is 25px.
const CELL =
    "box-border border-0 border-b border-r border-solid border-border-muted px-2 py-1 text-meta last:border-r-0"
const HEAD = "bg-background text-muted-foreground"
const RING = "shadow-[inset_0_0_0_2px_var(--ring)]"
// An image: the fill of a sticky cell must stay over its solid ground.
const FILL = "bg-[image:linear-gradient(var(--selected),var(--selected))]"

/** One grid row; memoized so a selection change redraws only the rows it touches. */
const GridRow = memo(function GridRow({
    cells,
    r,
    label,
    width,
    commenting,
    hovering,
    selLeft,
    selRight,
    sticky,
}: {
    cells: SheetCell[]
    r: number
    label: number
    width: number
    commenting: boolean
    hovering: boolean
    /** The selected columns in this row, inclusive; -1 when none. */
    selLeft: number
    selRight: number
    sticky: boolean
}) {
    // Under the row of letters.
    const pin = sticky ? "sticky top-6.25 z-[5] bg-background" : ""
    const hover = hovering ? "hover:shadow-[inset_0_0_0_2px_var(--ring)]" : ""
    return (
        <tr>
            <th
                className={`sticky left-0 text-right font-normal tabular-nums ${sticky ? "top-6.25 z-20" : "z-10"} ${CELL} ${HEAD}`}
            >
                {label}
            </th>
            {range(width).map((c) => {
                const cell = cells[c]
                if (!cell) return <td key={c} className={`${CELL} ${pin}`} />
                // The first column names the row, so its numbers read as text.
                const end = "value" in cell ? cell.numeric && c > 0 : true
                const picked = c >= selLeft && c <= selRight ? (commenting ? FILL : RING) : ""
                return (
                    <td
                        key={c}
                        data-row={r}
                        data-col={c}
                        className={`max-w-80 truncate font-normal text-foreground ${end ? "text-right tabular-nums" : "text-left"} ${CELL} ${pin} ${hover} ${picked}`}
                    >
                        <PreviewCell cell={cell} />
                    </td>
                )
            })}
        </tr>
    )
})

/** Picked at first, as in a spreadsheet, so the bar is never blank. */
const FIRST_CELL: CellBox = {top: 0, left: 0, bottom: 0, right: 0}

/** A sheet as a grid: column letters, row numbers, and a formula bar for the picked cell. */
export function SheetGrid({
    rows,
    origin,
    comments,
    stickyFirstRow = false,
}: {
    rows: SheetCell[][]
    origin: CellOrigin
    /** Comment mode: cells select a range by pointer instead of one cell by click. */
    comments?: CellSelection
    /** Keeps row 1 in view while scrolling, for files whose first row names the columns. */
    stickyFirstRow?: boolean
}) {
    // Tied to the rows it was picked on, so a refreshed file starts at its first cell.
    const [picked, setPicked] = useState<{rows: SheetCell[][]; box: CellBox} | null>(null)
    const box = comments ? comments.box : picked?.rows === rows ? picked.box : FIRST_CELL
    const read = box ?? FIRST_CELL
    const width = tableWidth(rows)
    const onClick = (e: MouseEvent) => {
        const cell =
            e.target instanceof Element ? e.target.closest<HTMLElement>("[data-row]") : null
        if (!cell) return
        const r = Number(cell.dataset.row)
        const c = Number(cell.dataset.col)
        setPicked({rows, box: {top: r, left: c, bottom: r, right: c}})
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <FormulaBar
                address={encodeCell(origin.r + read.top, origin.c + read.left)}
                cell={rows[read.top]?.[read.left]}
            />
            <div className="min-h-0 flex-1 overflow-auto">
                <table
                    className={`w-full border-separate border-spacing-0 ${comments ? "select-none" : ""} ${comments && !comments.held ? "cursor-cell" : ""}`}
                    onPointerDown={comments?.onPointerDown}
                    onPointerOver={comments?.onPointerOver}
                    onClick={comments ? undefined : onClick}
                >
                    <thead>
                        <tr>
                            <th className={`sticky left-0 top-0 z-30 w-px ${CELL} ${HEAD}`} />
                            {range(width).map((c) => (
                                <th
                                    key={c}
                                    className={`sticky top-0 z-20 text-left font-medium ${CELL} ${HEAD}`}
                                >
                                    {columnName(origin.c + c)}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((cells, r) => {
                            const inBox = !!box && r >= box.top && r <= box.bottom
                            return (
                                <GridRow
                                    key={r}
                                    cells={cells}
                                    r={r}
                                    label={origin.r + r + 1}
                                    width={width}
                                    commenting={!!comments}
                                    hovering={!!comments && !comments.held}
                                    selLeft={inBox ? box.left : -1}
                                    selRight={inBox ? box.right : -1}
                                    sticky={stickyFirstRow && r === 0}
                                />
                            )
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    )
}

/** What the caps left out ("showing the first 500"); null when the whole sheet is here. */
const useCutText = (sheet: Sheet): string | null => {
    const t = useT(drivePreviewCatalog)
    const shown = {rows: sheet.rows.length, columns: tableWidth(sheet.rows)}
    const values = {rows: formatNumber(shown.rows), columns: formatNumber(shown.columns)}
    const rowsCut = sheet.size.rows > shown.rows
    const columnsCut = sheet.size.columns > shown.columns
    if (rowsCut && columnsCut)
        return t("entityUi.drivePreview.showingFirstRowsAndColumns", values)
    if (rowsCut) return t("entityUi.drivePreview.showingFirstRows", values)
    if (columnsCut) return t("entityUi.drivePreview.showingFirstColumns", values)
    return null
}

/** The bar under a sheet: its tabs and what the caps cut, or its size. */
export function SheetFooter({sheet, children}: {sheet: Sheet; children?: ReactNode}) {
    const t = useT(drivePreviewCatalog)
    const cut = useCutText(sheet)
    const {rows, columns} = sheet.size
    const size = [
        t("entityUi.drivePreview.rowCount", {count: rows, number: formatNumber(rows)}),
        t("entityUi.drivePreview.columnCount", {count: columns, number: formatNumber(columns)}),
    ]
    return (
        <div
            className={`box-border flex h-11 shrink-0 items-center gap-3 border-0 border-t border-solid border-border-muted text-meta font-normal text-muted-foreground ${
                children ? "px-2" : "px-4"
            }`}
        >
            {children ? <div className="min-w-0 flex-1">{children}</div> : null}
            <span className={children ? "shrink-0" : "min-w-0 truncate"}>
                {(children ? [cut] : [...size, cut]).filter(Boolean).join(" · ")}
            </span>
        </div>
    )
}
