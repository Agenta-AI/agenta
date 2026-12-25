import {createContext, useContext, useId, useLayoutEffect, useRef, type ReactNode} from "react"

import {useScrollFadeEdges} from "../../foundation/hooks/useScrollFadeEdges"
import {useSwapsIn} from "../../foundation/hooks/useSwapsIn"
import {cn} from "../../foundation/utils/cn"
import {MenuGlide} from "../../primitives/menu-glide"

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
    /** "flat": no border, 2px between rows (history, search results). */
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

/** The first button after `row` in `scope`, else the last one before it. */
const buttonNear = (row: HTMLElement, scope: Element | null | undefined) => {
    const buttons = [
        ...(scope?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []),
    ].filter((each) => !each.closest("[inert]"))
    const isAfter = (each: HTMLElement) =>
        Boolean(row.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING)
    return buttons.find(isAfter) ?? buttons.at(-1)
}

/** A row that leaves with the focus in it gives it to a row of its group, else to what is near in the pane. */
const passFocusOn = (row: HTMLElement | null) => {
    if (!row?.contains(document.activeElement)) return
    const next = buttonNear(row, row.parentElement) ?? buttonNear(row, row.closest("[data-pane]"))
    next?.focus()
}

function FoldRowBox({
    phase,
    leaving,
    children,
}: {
    phase: FoldPhase
    leaving: boolean
    children: ReactNode
}) {
    const box = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        if (leaving) passFocusOn(box.current)
    }, [leaving])
    return (
        <div ref={box} data-fold={phase} inert={leaving} className="min-w-0">
            {children}
        </div>
    )
}

/** A label over a list of rows; one hover fill glides between the rows that open or pick. */
export function ListGroup({foldKey, children, ...props}: ListGroupProps) {
    const {rows, group} = useFoldRows(foldKey === undefined ? null : children, foldKey)
    const swapsIn = useSwapsIn(foldKey === "loading")
    if (foldKey === undefined) return <ListGroupBox {...props}>{children}</ListGroupBox>
    if (rows.length === 0) return null
    return (
        <ListGroupBox {...props} phase={group} swapsIn={swapsIn}>
            {rows.map(({key, node, phase}) => (
                <FoldRowBox
                    key={key}
                    phase={group === "still" ? phase : "still"}
                    leaving={phase === "leaving"}
                >
                    {node}
                </FoldRowBox>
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
            <div
                ref={scroller}
                data-variant={variant}
                className={cn(
                    "flex min-w-0 flex-col",
                    swapsIn && "ag-pane-swap",
                    capped && "ag-scroll-fade max-h-80 !overflow-y-auto [&>*]:shrink-0",
                    variant === "flat"
                        ? "gap-0.5"
                        : cn(
                              PART.group,
                              "overflow-hidden",
                              "[&>[data-group-row]+[data-group-row]]:border-t [&>[data-group-row]+[data-group-row]]:border-solid [&>[data-group-row]+[data-group-row]]:border-border-muted",
                              "[&>[data-fold]+[data-fold]>[data-group-row]]:border-t [&>[data-fold]+[data-fold]>[data-group-row]]:border-solid [&>[data-fold]+[data-fold]>[data-group-row]]:border-border-muted",
                              // One line of help is a muted block, not a boxed row.
                              "has-[>[data-slot=empty-row]]:border-0 has-[>[data-slot=empty-row]]:bg-muted",
                              "has-[>[data-fold]>[data-slot=empty-row]]:border-0 has-[>[data-fold]>[data-slot=empty-row]]:bg-muted",
                          ),
                )}
            >
                <MenuGlide hover rest={false} />
                <MenusAtRestContext.Provider value={menusAtRest}>
                    <ListLinesContext.Provider value={lines}>{children}</ListLinesContext.Provider>
                </MenusAtRestContext.Provider>
            </div>
        </section>
    )
}
