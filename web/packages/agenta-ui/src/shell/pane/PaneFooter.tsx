import {createContext, useContext, type ReactNode} from "react"

import {createPortal} from "react-dom"

import {cn} from "../../foundation/utils/cn"

import {PANE} from "./pane-metrics"
import {usePaneFoot} from "./PaneToaster"

/** Where a footer draws. Undefined: in place. Null: the slot is not on screen yet. */
export const PaneFooterSlotContext = createContext<HTMLElement | null | undefined>(undefined)

export interface PaneFooterProps {
    /** A line over the buttons: a confirm question, or why an action failed. */
    notice?: ReactNode
    /** One line at the left: what the view waits for ("Finish signing in"). */
    hint?: string
    /** An action at the left (Remove, Run now). */
    start?: ReactNode
    /** Cancel, then the primary. */
    children?: ReactNode
    /** One menu row over the whole width, in place of all of the above. */
    row?: ReactNode
}

/** The one footer. From inside a `PaneRoot` it draws at the pane's foot, wherever it is rendered. */
export function PaneFooter({notice, hint, start, children, row}: PaneFooterProps) {
    const slot = useContext(PaneFooterSlotContext)
    const ref = usePaneFoot()
    if (slot === null) return null
    const footer = (
        <div
            ref={ref}
            data-slot="pane-footer"
            className={cn("shrink-0 bg-background pb-[env(safe-area-inset-bottom,0px)]", PANE.line)}
        >
            {notice ? (
                <div
                    data-slot="pane-footer-notice"
                    className={cn("box-border px-3 pt-2.5", PANE.column)}
                >
                    {notice}
                </div>
            ) : null}
            {row ? (
                <div className={cn("box-border p-1", PANE.column)}>{row}</div>
            ) : (
                <div
                    data-slot="pane-footer-row"
                    className={cn(
                        "box-border flex min-w-0 items-center gap-2",
                        // Full-width buttons at the phone size; in a sheet one over the other (`pane.css`).
                        "in-data-[part-size=phone]:flex-wrap",
                        PANE.column,
                        PANE.footer,
                    )}
                >
                    {hint ? (
                        <span
                            role="status"
                            className="min-w-0 flex-1 text-meta text-muted-foreground in-data-[part-size=phone]:basis-full"
                        >
                            {hint}
                        </span>
                    ) : null}
                    {start ? (
                        <span
                            data-slot="pane-footer-start"
                            className="flex min-w-0 items-center gap-2 has-[[data-footer-start]:empty]:hidden in-data-[part-size=phone]:basis-full in-data-[part-size=phone]:[&>*]:flex-1"
                        >
                            {start}
                        </span>
                    ) : null}
                    {children ? (
                        <span
                            data-slot="pane-footer-buttons"
                            className="ml-auto flex shrink-0 items-center gap-2 in-data-[part-size=phone]:basis-full in-data-[part-size=phone]:[&>*]:flex-1"
                        >
                            {children}
                        </span>
                    ) : null}
                </div>
            )}
        </div>
    )
    return slot ? createPortal(footer, slot) : footer
}
