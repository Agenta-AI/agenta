import {useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject} from "react"

import {cn} from "@agenta/ui/ui"

import {useMoreBelow} from "./useMoreBelow"

/** How near the end counts as the end, for the next page of a list. */
const NEAR_END_PX = 160

/** Scrolls to the open row once, as soon as the list has it. A row in view stays where it is. */
const useRevealOpenRow = (scroller: RefObject<HTMLElement | null>, openKey?: string) => {
    const revealed = useRef<string | undefined>(undefined)
    useEffect(() => {
        if (!openKey || revealed.current === openKey) return
        const row = scroller.current?.querySelector('[data-session][data-current="true"]')
        if (!row) return
        revealed.current = openKey
        row.scrollIntoView({block: "nearest"})
    })
}

/** Where each list was scrolled to. A page brings its own sidebar, which goes on from there. */
const lastTop = new Map<string, number>()

/** The sidebar's scroller: no bar, and a fade while more rows follow. */
export const ScrollArea = ({
    onReachEnd,
    keepAs,
    openKey,
    className,
    children,
}: {
    onReachEnd?: () => void
    /** The list's name, for its scroll position on the next page. */
    keepAs?: string
    /** The open row: it comes into view when it changes. */
    openKey?: string
    className?: string
    children: ReactNode
}) => {
    const scroller = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const top = keepAs && lastTop.get(keepAs)
        if (top && scroller.current) scroller.current.scrollTop = top
    }, [keepAs])
    useRevealOpenRow(scroller, openKey)
    useMoreBelow(scroller, (left) => {
        if (left < NEAR_END_PX) onReachEnd?.()
    })
    return (
        <div
            ref={scroller}
            data-sb-scroll=""
            onScroll={
                keepAs ? (event) => lastTop.set(keepAs, event.currentTarget.scrollTop) : undefined
            }
            className={cn("ag-sb-scroll ag-sb-more", className)}
        >
            <div>{children}</div>
        </div>
    )
}
