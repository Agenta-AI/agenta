import {useLayoutEffect, useState, type ReactNode} from "react"

import clsx from "clsx"

export interface AutoHeightProps {
    children: ReactNode
    /** Classes for the clip box (the part whose height moves). */
    className?: string
    /** Classes for the measured content box. */
    innerClassName?: string
}

/**
 * A box whose height eases to its content's height on every change — a line, a card or a banner
 * added or removed. Mounts at its natural height; `HeightCollapse` is for open/closed content.
 */
export function AutoHeight({children, className, innerClassName}: AutoHeightProps) {
    // Keyed by node: the content box can remount.
    const [box, setBox] = useState<HTMLDivElement | null>(null)
    const [height, setHeight] = useState<number | null>(null)
    useLayoutEffect(() => {
        if (!box || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => {
            // A hidden pane (no boxes) reads 0; keep the last height so showing it again does not grow in.
            if (box.getClientRects().length === 0) return
            setHeight(box.offsetHeight)
        })
        observer.observe(box)
        return () => observer.disconnect()
    }, [box])

    return (
        <div
            className={clsx(
                "shrink-0 overflow-hidden transition-[height] duration-base ease-in-out motion-reduce:transition-none",
                className,
            )}
            style={height === null ? undefined : {height}}
        >
            {/* flow-root keeps a child's edge margin inside the measured box. */}
            <div ref={setBox} className={clsx("flow-root", innerClassName)}>
                {children}
            </div>
        </div>
    )
}
