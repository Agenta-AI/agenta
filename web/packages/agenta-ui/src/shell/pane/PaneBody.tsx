import {useRef, type ReactNode} from "react"

import {useScrollFadeEdges} from "../../foundation/hooks/useScrollFadeEdges"
import {cn} from "../../foundation/utils/cn"

import {PANE} from "./pane-metrics"

export interface PaneBodyProps {
    id?: string
    /** "fill": the content scrolls by itself (an editor, a chat). It gets no padding. */
    mode?: "scroll" | "fill"
    children: ReactNode
}

/**
 * The one scroll container of a view: a 760px column, and the container `pane-view`. It fills its
 * host, a flex column or a plain box with a height, so an empty or error block is centred in it.
 */
export function PaneBody({id, mode = "scroll", children}: PaneBodyProps) {
    const ref = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(ref, {enabled: mode === "scroll"})
    if (mode === "fill")
        return (
            <div
                id={id}
                className="@container/pane-view flex h-full min-h-0 min-w-0 flex-1 flex-col"
            >
                <div className={cn("flex min-h-0 flex-1 flex-col", PANE.column)}>{children}</div>
            </div>
        )
    return (
        <div
            id={id}
            ref={ref}
            className="ag-scroll-fade @container/pane-view h-full min-h-0 min-w-0 flex-1 overflow-y-auto"
        >
            <div
                data-slot="pane-body"
                className={cn(
                    "box-border flex min-h-full min-w-0 flex-col",
                    PANE.column,
                    PANE.body,
                    PANE.stack,
                )}
            >
                {children}
            </div>
        </div>
    )
}
