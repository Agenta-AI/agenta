import {useId, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import {HeightCollapse} from "@agenta/ui/layout"
import {cn, LIFT} from "@agenta/ui/styles"
import {CollapseCaret} from "@agenta/ui/ui"
import {flushSync} from "react-dom"

/** A list shows this many rows; the last line shows the rest. */
const ROWS_SHOWN = 5

/** A button that is a line of the card, so not the kit's: no padding, no fill, and no phone size. */
const LINE_BUTTON =
    "focus-ring-inset flex cursor-pointer items-center justify-start gap-1.5 rounded-sm border-0 bg-transparent p-0 text-left font-[inherit]"

export interface StepRow {
    key: string
    /** The field's name, or the item's logo and name. Absent, the value takes the whole row. */
    name?: ReactNode
    value?: ReactNode
}

/** A nested value's button cannot wrap around the room on the first line, so it stops before it. */
const CELL =
    "min-w-0 py-1 break-words [overflow-wrap:anywhere] [&>span:first-child:empty~button]:max-w-[calc(100%-44px)]"

const SUBGRID = "col-span-2 grid min-w-0 grid-cols-subgrid"

const Row = ({row: {name, value}, room = false}: {row: StepRow; room?: boolean}) => {
    const spacer = room ? <span className="float-right h-5 w-11" /> : null
    if (name === undefined || value === undefined)
        return (
            <div className={cn(CELL, "col-span-2")}>
                {spacer}
                {name ?? value}
            </div>
        )
    return (
        <div data-slot="step-row" className={SUBGRID}>
            <div className={cn(CELL, "text-muted-foreground")}>{name}</div>
            <div className={CELL}>
                {spacer}
                {value}
            </div>
        </div>
    )
}

/** Rows in two columns: a name and its value. `first` leaves room for the card's actions, on its
 * first line only. */
export const StepRows = ({
    lead,
    rows,
    first = false,
    long = false,
}: {
    /** A line before the rows that the list does not count: the input. */
    lead?: StepRow | null
    rows: readonly StepRow[]
    first?: boolean
    /** A list: five rows, then one line for the rest. */
    long?: boolean
}) => {
    const t = useT(chatActivityCatalog)
    const [all, setAll] = useState(false)
    const grid = useRef<HTMLDivElement>(null)
    const listed = long ? rows.slice(0, ROWS_SHOWN) : rows
    const rest = rows.slice(listed.length)
    return (
        <>
            <div
                ref={grid}
                tabIndex={-1}
                className="grid min-w-0 grid-cols-[fit-content(144px)_minmax(0,1fr)] gap-x-4 outline-none"
            >
                {(lead ? [lead, ...listed] : listed).map((row, at) => (
                    <Row key={row.key} row={row} room={first && at === 0} />
                ))}
                {rest.length ? (
                    <HeightCollapse open={all} fold className={SUBGRID} contentClassName={SUBGRID}>
                        {all ? rest.map((row) => <Row key={row.key} row={row} />) : null}
                    </HeightCollapse>
                ) : null}
            </div>
            {rest.length && !all ? (
                <button
                    type="button"
                    onClick={() => {
                        flushSync(() => setAll(true))
                        // The button goes away under the focus: the rows it showed take it.
                        grid.current?.focus({preventScroll: true})
                    }}
                    className={cn(
                        LINE_BUTTON,
                        "h-7 w-full text-meta text-muted-foreground transition-colors hover:text-foreground",
                    )}
                >
                    <CollapseCaret open />
                    <span className={LIFT.meta}>
                        {t("chat.activity.showMore", {count: rest.length})}
                    </span>
                </button>
            ) : null}
        </>
    )
}

/** A nested value: its name or its count. Nothing inside is built until it opens. */
export const StepLevel = ({label, children}: {label: string; children: () => ReactNode}) => {
    const [open, setOpen] = useState(false)
    const regionId = useId()
    return (
        <>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={regionId}
                onClick={() => setOpen(!open)}
                className={cn(LINE_BUTTON, "h-5 max-w-full min-w-0 text-body-sm text-foreground")}
            >
                <span className={cn("min-w-0 truncate", LIFT.detail)}>{label}</span>
                <CollapseCaret open={open} />
            </button>
            <div id={regionId}>
                <HeightCollapse open={open} fold lazy>
                    {() => <div className="-mb-1 pt-1">{children()}</div>}
                </HeightCollapse>
            </div>
        </>
    )
}
