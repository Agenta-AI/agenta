import {useEffect, useRef, type ReactNode} from "react"

import {cn} from "@agenta/ui/ui"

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
    const content = useRef<HTMLDivElement>(null)
    const reachEnd = useRef(onReachEnd)
    useEffect(() => {
        reachEnd.current = onReachEnd
    })
    useEffect(() => {
        const box = scroller.current
        const inner = content.current
        if (!box || !inner) return
        const read = () => {
            const left = box.scrollHeight - box.clientHeight - box.scrollTop
            box.dataset.more = String(left > 1)
            if (box.clientHeight > 0 && left < NEAR_END_PX) reachEnd.current?.()
        }
        read()
        box.addEventListener("scroll", read, {passive: true})
        const sizes = new ResizeObserver(read)
        sizes.observe(box)
        sizes.observe(inner)
        return () => {
            box.removeEventListener("scroll", read)
            sizes.disconnect()
        }
    }, [])
    return (
        <div ref={scroller} data-sb-scroll="" className={cn("ag-sb-scroll", className)}>
            <div ref={content}>{children}</div>
        </div>
    )
}
