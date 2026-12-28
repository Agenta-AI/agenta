import {useRef, type ReactNode} from "react"

import {cn} from "@agenta/ui/ui"

import {useMoreBelow} from "./useMoreBelow"

/** How near the end counts as the end, for the next page of a list. */
const NEAR_END_PX = 160

/** The sidebar's scroller: no bar, and a fade while more rows follow. */
export const ScrollArea = ({
    onReachEnd,
    className,
    children,
}: {
    onReachEnd?: () => void
    className?: string
    children: ReactNode
}) => {
    const scroller = useRef<HTMLDivElement>(null)
    useMoreBelow(scroller, (left) => {
        if (left < NEAR_END_PX) onReachEnd?.()
    })
    return (
        <div ref={scroller} data-sb-scroll="" className={cn("ag-sb-scroll ag-sb-more", className)}>
            <div>{children}</div>
        </div>
    )
}
