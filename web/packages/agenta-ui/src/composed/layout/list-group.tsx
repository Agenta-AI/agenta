import {createContext, useContext, useId, type ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {MenuGlide} from "../../primitives/menu-glide"

import {GroupLabel, type GroupLabelProps} from "./group-label"
import {PART} from "./part-metrics"

/** One height for a whole list. "phone-2": one line, and a second line at the phone size. */
export type ListLines = 1 | 2 | "phone-2"

const ListLinesContext = createContext<ListLines>(1)
export const useListLines = () => useContext(ListLinesContext)

interface ListGroupBaseProps {
    /** "flat": no border, 2px between rows (history, search results). */
    variant?: "bordered" | "flat"
    lines?: ListLines
    /** Sets `data-config-section`, for a section crumb and the builder's marks. */
    section?: string
    children: ReactNode
}

/** A group has a visible label, or a name for assistive tech. */
export type ListGroupProps = ListGroupBaseProps &
    (
        | {label: Omit<GroupLabelProps, "id">; "aria-label"?: never}
        | {label?: never; "aria-label": string}
    )

/** A label over a list of rows; one hover fill glides between the rows that open or pick. */
export function ListGroup({
    label,
    "aria-label": ariaLabel,
    variant = "bordered",
    lines = 1,
    section,
    children,
}: ListGroupProps) {
    const labelId = useId()
    return (
        <section
            data-slot="list-group"
            data-config-section={section}
            tabIndex={section ? -1 : undefined}
            aria-labelledby={label ? labelId : undefined}
            aria-label={ariaLabel}
            className={cn("flex min-w-0 flex-col outline-none", PART.labelGap)}
        >
            {label ? <GroupLabel {...label} id={labelId} /> : null}
            <div
                data-variant={variant}
                className={cn(
                    "flex min-w-0 flex-col",
                    variant === "flat"
                        ? "gap-0.5"
                        : cn(
                              PART.group,
                              "overflow-hidden",
                              "[&>[data-group-row]+[data-group-row]]:border-t [&>[data-group-row]+[data-group-row]]:border-solid [&>[data-group-row]+[data-group-row]]:border-border-muted",
                              // One line of help is a muted block, not a boxed row.
                              "has-[>[data-slot=empty-row]]:border-0 has-[>[data-slot=empty-row]]:bg-muted",
                          ),
                )}
            >
                <MenuGlide hover rest={false} />
                <ListLinesContext.Provider value={lines}>{children}</ListLinesContext.Provider>
            </div>
        </section>
    )
}
