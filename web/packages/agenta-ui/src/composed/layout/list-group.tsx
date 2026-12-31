import {createContext, useContext, useId, useRef, type ReactNode} from "react"

import {useScrollFadeEdges} from "../../foundation/hooks/useScrollFadeEdges"
import {useSwapsIn} from "../../foundation/hooks/useSwapsIn"
import {cn} from "../../foundation/utils/cn"
import {GlideList} from "../../primitives/menu-glide"

import {GroupLabel, type GroupLabelProps} from "./group-label"
import {PART} from "./part-metrics"
import {useFoldRows, type FoldPhase} from "./use-fold-rows"

/** One height for a whole list. "phone-2": one line, and a second line at the phone size. */
export type ListLines = 1 | 2 | "phone-2"

const ListLinesContext = createContext<ListLines>(1)
export const useListLines = () => useContext(ListLinesContext)

/** The list shows the ··· of its rows at rest. */
const MenusAtRestContext = createContext(false)
export const useMenusAtRest = () => useContext(MenusAtRestContext)

interface ListGroupBaseProps {
    /** "flat": no line, 2px between rows, and the fills go 8px past the column (history, results). */
    variant?: "bordered" | "flat"
    lines?: ListLines
    /** The ··· of its rows shows at rest, not on hover (a list of things to manage). */
    menusAtRest?: boolean
    /** Sets `data-config-section`, for a section crumb and the builder's marks. */
    section?: string
    /** Caps the group at 320px; its rows scroll inside, with a fade at an edge that hides rows. */
    capped?: boolean
    /**
     * Rows that come or go fold while this stays the same; a new value swaps them. "loading": the
     * rows are a loading shape, and what takes their place fades in. Absent: no motion.
     */
    foldKey?: string
    children: ReactNode
}

/** A group has a visible label, or a name for assistive tech. */
export type ListGroupProps = ListGroupBaseProps &
    (
        | {label: Omit<GroupLabelProps, "id">; "aria-label"?: never}
        | {label?: never; "aria-label": string}
    )

/** A label over a list of rows; one hover fill glides between the rows that open or pick. */
export function ListGroup({foldKey, children, ...props}: ListGroupProps) {
    const {rows, group} = useFoldRows(foldKey === undefined ? null : children, foldKey)
    const swapsIn = useSwapsIn(foldKey === "loading")
    if (foldKey === undefined) return <ListGroupBox {...props}>{children}</ListGroupBox>
    if (rows.length === 0) return null
    return (
        <ListGroupBox {...props} phase={group} swapsIn={swapsIn}>
            {rows.map(({key, node, phase}) => (
                // Off while it leaves: the pane gives its focus to the next row.
                <div
                    key={key}
                    data-fold={group === "still" ? phase : "still"}
                    inert={phase === "leaving"}
                    className="min-w-0"
                >
                    {node}
                </div>
            ))}
        </ListGroupBox>
    )
}

function ListGroupBox({
    label,
    "aria-label": ariaLabel,
    variant = "bordered",
    lines = 1,
    menusAtRest = false,
    section,
    capped = false,
    phase,
    swapsIn = false,
    children,
}: ListGroupProps & {phase?: FoldPhase; swapsIn?: boolean}) {
    const labelId = useId()
    const scroller = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(scroller, {enabled: capped})
    return (
        <section
            data-slot="list-group"
            data-config-section={section}
            data-fold={phase}
            tabIndex={section ? -1 : undefined}
            aria-labelledby={label ? labelId : undefined}
            aria-label={ariaLabel}
            className={cn("flex min-w-0 flex-col outline-none", PART.labelGap)}
        >
            {label ? <GroupLabel {...label} id={labelId} /> : null}
            {/* The line is on a box around the scroller, whose fade would cut it. */}
            <div
                className={cn(
                    "min-w-0",
                    swapsIn && "ag-pane-swap",
                    variant === "flat"
                        ? "-mx-2 in-data-[part-size=phone]:-mx-3"
                        : cn(
                              PART.group,
                              // One line of help is a muted block, not a boxed row.
                              "has-[>*>[data-slot=empty-row]]:shadow-none",
                              "has-[>*>[data-fold]>[data-slot=empty-row]]:shadow-none",
                          ),
                )}
            >
                <GlideList
                    ownSelected
                    ref={scroller}
                    data-variant={variant}
                    className={cn(
                        "flex min-w-0 flex-col",
                        capped && "ag-scroll-fade max-h-80 overflow-y-auto [&>*]:shrink-0",
                        variant === "flat"
                            ? "gap-0.5 in-data-[part-size=phone]:gap-1"
                            : PART.rowLines,
                    )}
                >
                    <MenusAtRestContext.Provider value={menusAtRest}>
                        <ListLinesContext.Provider value={lines}>
                            {children}
                        </ListLinesContext.Provider>
                    </MenusAtRestContext.Provider>
                </GlideList>
            </div>
        </section>
    )
}
