import {createContext, useContext, useEffect, useRef, type ReactNode} from "react"

import {createPortal} from "react-dom"

import {cn} from "../../foundation/utils/cn"

import {PANE} from "./pane-metrics"

/** Where a footer draws. Undefined: in place. Null: the slot is not on screen yet. */
export const PaneFooterSlotContext = createContext<HTMLElement | null | undefined>(undefined)

/** Internal: a pane keeps its toasts above the footer on screen; a hidden footer measures 0. */
export const PaneFooterHeightContext = createContext<
    ((footer: HTMLElement, height: number) => void) | null
>(null)

export interface PaneFooterProps {
    /** A line over the buttons: a confirm question, or why an action failed. */
    notice?: ReactNode
    /** One line at the left: why the primary is off ("Add a server URL"). */
    hint?: string
    /** An action at the left (Remove, Run now). */
    start?: ReactNode
    /** Cancel, then the primary. */
    children?: ReactNode
}

/** The one footer. From inside a `PaneRoot` it draws at the pane's foot, wherever it is rendered. */
export function PaneFooter({notice, hint, start, children}: PaneFooterProps) {
    const slot = useContext(PaneFooterSlotContext)
    const report = useContext(PaneFooterHeightContext)
    const ref = useRef<HTMLDivElement>(null)
    const drawn = slot !== null
    useEffect(() => {
        const node = ref.current
        if (!node || !report || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => report(node, node.offsetHeight))
        observer.observe(node)
        return () => {
            observer.disconnect()
            report(node, 0)
        }
    }, [report, drawn])
    if (!drawn) return null
    const footer = (
        <div
            ref={ref}
            data-slot="pane-footer"
            className="shrink-0 border-0 border-t border-solid border-border-muted bg-background pb-[env(safe-area-inset-bottom,0px)]"
        >
            {notice ? <div className={cn("px-3 pt-2.5", PANE.column)}>{notice}</div> : null}
            <div
                className={cn(
                    "box-border flex min-w-0 items-center gap-2",
                    // Full-width buttons at the phone size, the primary first.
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
                    <span className="flex min-w-0 items-center gap-2 has-[[data-footer-start]:empty]:hidden in-data-[part-size=phone]:basis-full in-data-[part-size=phone]:[&>*]:flex-1">
                        {start}
                    </span>
                ) : null}
                {children ? (
                    <span className="ml-auto flex shrink-0 items-center gap-2 in-data-[part-size=phone]:basis-full in-data-[part-size=phone]:[&>*]:flex-1">
                        {children}
                    </span>
                ) : null}
            </div>
        </div>
    )
    return slot ? createPortal(footer, slot) : footer
}
