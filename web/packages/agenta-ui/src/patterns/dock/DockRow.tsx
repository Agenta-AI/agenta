import type {ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"

export type DockRowState = "idle" | "selected" | "answered" | "error"

export interface DockRowProps {
    /** A 16px Mark or a number chip at the start. */
    mark?: ReactNode
    label: ReactNode
    /** A plain summary on the same line, after the label. */
    summary?: ReactNode
    /** A second line: the row becomes a 48px two-line row (ROW-01). */
    sub?: ReactNode
    /** A line under the text that wraps (a change's risk). */
    note?: ReactNode
    /** A value at the end that truncates; the label then takes at most 55% (a review row). */
    value?: ReactNode
    /** Controls or a status at the end (✕ ✓, a check, a spinner, "Denied"). */
    end?: ReactNode
    state?: DockRowState
    /** Shows `end` only on hover or focus; touch shows it always. */
    endOnHover?: boolean
    onClick?: () => void
    disabled?: boolean
    className?: string
    "aria-selected"?: boolean
    role?: string
    id?: string
    "aria-label"?: string
    [data: `data-${string}`]: string | boolean | undefined
}

/** Two lines of text, as one block: 0.25px at 13px over 12px, and right as they are on a phone. */
const LIFT_TWO_LINES = "[translate:0_-0.25px] in-data-[phone-scale]:translate-none"

/**
 * One row of a dock list: 36px for one line, 48px for two (ROW-01), radius-md. It carries
 * `ag-menu-row`, so a `MenuGlide` in its list draws the one hover fill that glides between rows.
 */
export const DockRow = ({
    mark,
    label,
    summary,
    sub,
    note,
    value,
    end,
    state = "idle",
    endOnHover = false,
    onClick,
    disabled,
    className,
    ...aria
}: DockRowProps) => {
    const Tag = onClick ? "button" : "div"
    const text = (
        <span
            className={cn(
                "flex min-w-0",
                value ? "max-w-[55%] shrink-0" : "flex-1",
                sub ? "flex-col" : "items-baseline gap-2",
                note ? null : sub ? LIFT_TWO_LINES : LIFT.label,
            )}
        >
            <span className="truncate">{label}</span>
            {summary ? (
                <span className="min-w-0 truncate text-meta text-muted-foreground">{summary}</span>
            ) : null}
            {sub ? <span className="truncate text-meta text-muted-foreground">{sub}</span> : null}
        </span>
    )
    return (
        <Tag
            type={onClick ? "button" : undefined}
            disabled={onClick ? disabled : undefined}
            onClick={onClick}
            {...aria}
            // After the spread: a dialog trigger's open state must not replace the row state.
            data-state={state}
            className={cn(
                "ag-menu-row group/row relative box-border flex w-full min-w-0 items-center rounded-md border-0 bg-transparent px-2 text-left font-[inherit] text-label text-foreground",
                sub
                    ? "min-h-row-double py-1.5"
                    : "min-h-row-single py-1 in-data-[phone-scale]:py-1.5",
                sub && mark ? "gap-3" : "gap-2",
                onClick && "cursor-pointer focus-ring-inset disabled:cursor-default",
                state === "selected" && "bg-selected",
                state === "error" && "bg-destructive/10",
                state === "answered" && "text-muted-foreground",
                className,
            )}
        >
            {mark ? <span className="flex shrink-0 items-center">{mark}</span> : null}
            {note ? (
                <span className={cn("flex min-w-0 flex-1 flex-col", LIFT_TWO_LINES)}>
                    {text}
                    {note}
                </span>
            ) : (
                text
            )}
            {value ? (
                <span className={cn("ml-auto min-w-0 truncate", LIFT.label)}>{value}</span>
            ) : null}
            {end ? (
                <span
                    className={cn(
                        "flex shrink-0 items-center gap-1",
                        endOnHover &&
                            "opacity-0 transition-opacity duration-fast ease-out group-hover/row:opacity-100 group-focus-within/row:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100",
                    )}
                >
                    {end}
                </span>
            ) : null}
        </Tag>
    )
}
