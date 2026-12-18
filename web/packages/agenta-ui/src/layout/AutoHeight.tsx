import {useLayoutEffect, useRef, useState, type ReactNode} from "react"

import clsx from "clsx"

export interface AutoHeightProps {
    children: ReactNode
    /** Classes for the clip box (the part whose height moves). */
    className?: string
    /** Classes for the measured content box. */
    innerClassName?: string
    /** `ease-out`, the dock's height motion; the default eases in and out. */
    easing?: "in-out" | "out"
    /** `bottom` pins the content to the box's bottom, so a box resting on something grows at its top. */
    anchor?: "top" | "bottom"
}

/** Two sizes this close together are one inner animation, which the box follows frame by frame. */
const FOLLOW_MS = 80

/** A box whose height eases to its content's; for open/closed content use `HeightCollapse`. */
export function AutoHeight({
    children,
    className,
    innerClassName,
    easing = "in-out",
    anchor = "top",
}: AutoHeightProps) {
    // Keyed by node: the content box can remount.
    const [box, setBox] = useState<HTMLDivElement | null>(null)
    const clipRef = useRef<HTMLDivElement>(null)
    const lastChange = useRef(-Infinity)
    useLayoutEffect(() => {
        const clip = clipRef.current
        if (!box || !clip || typeof ResizeObserver === "undefined") return
        // Written in the observer, which runs before paint, so the box moves in the content's frame.
        const observer = new ResizeObserver(() => {
            // A hidden pane (no boxes) reads 0; keep the last height so showing it again does not grow in.
            if (box.getClientRects().length === 0) return
            const now = performance.now()
            clip.style.transition = now - lastChange.current < FOLLOW_MS ? "none" : ""
            lastChange.current = now
            clip.style.height = `${box.offsetHeight}px`
        })
        observer.observe(box)
        return () => observer.disconnect()
    }, [box])

    return (
        <div
            className={clsx(
                "shrink-0 overflow-hidden transition-[height] duration-base motion-reduce:transition-none",
                easing === "out" ? "ease-out" : "ease-in-out",
                anchor === "bottom" && "flex flex-col justify-end",
                className,
            )}
            ref={clipRef}
        >
            {/* flow-root keeps a child's edge margin inside the measured box. */}
            <div ref={setBox} className={clsx("flow-root shrink-0", innerClassName)}>
                {children}
            </div>
        </div>
    )
}
