import {useEffect, useRef, useState, type KeyboardEvent, type PointerEvent} from "react"

import {clampPaneWidth, PANE_DEFAULT_WIDTH, PANE_KEY_STEP, PANE_MIN_WIDTH} from "./paneMode"

/** The pane's left edge: a drag draws live and stores on release; the keys store each step. */
export const usePaneResize = ({
    width,
    max,
    enabled,
    onCommit,
}: {
    /** The stored width. */
    width: number
    max: number
    /** False while the pane covers the page: it draws no edge. */
    enabled: boolean
    onCommit: (width: number) => void
}) => {
    const [live, setLive] = useState<number | null>(null)
    const drag = useRef<{id: number; x: number; width: number} | null>(null)
    // The edge left during a drag, so no release comes: the drag ends here.
    if (!enabled && live !== null) setLive(null)
    useEffect(() => {
        if (!enabled) drag.current = null
    }, [enabled])
    const shown = clampPaneWidth(live ?? width, max)

    const widthAt = (x: number) => {
        const start = drag.current
        return start ? clampPaneWidth(start.width + start.x - x, max) : shown
    }
    const end = () => {
        drag.current = null
        setLive(null)
    }
    const commit = (next: number) => onCommit(clampPaneWidth(next, max))

    return {
        shown,
        dragging: live !== null,
        edgeProps: {
            onPointerDown: (event: PointerEvent<HTMLElement>) => {
                if (event.button !== 0) return
                event.preventDefault()
                event.currentTarget.setPointerCapture?.(event.pointerId)
                event.currentTarget.focus({preventScroll: true})
                drag.current = {id: event.pointerId, x: event.clientX, width: shown}
                setLive(shown)
            },
            onPointerMove: (event: PointerEvent<HTMLElement>) => {
                if (drag.current?.id === event.pointerId) setLive(widthAt(event.clientX))
            },
            onPointerUp: (event: PointerEvent<HTMLElement>) => {
                if (drag.current?.id !== event.pointerId) return
                const next = widthAt(event.clientX)
                // A click with no move stores nothing: the drawn width can be under the stored one.
                const moved = next !== drag.current.width
                end()
                if (moved) commit(next)
            },
            // A touch the browser took over goes back to the stored width.
            onPointerCancel: (event: PointerEvent<HTMLElement>) => {
                if (drag.current?.id === event.pointerId) end()
            },
            onDoubleClick: () => commit(PANE_DEFAULT_WIDTH),
            onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
                // Back to the stored width; the pane stays open.
                if (event.key === "Escape" && drag.current) {
                    end()
                    event.preventDefault()
                    return
                }
                const step = event.shiftKey ? PANE_KEY_STEP * 4 : PANE_KEY_STEP
                if (event.key === "ArrowLeft") commit(shown + step)
                else if (event.key === "ArrowRight") commit(shown - step)
                else if (event.key === "Home") commit(PANE_MIN_WIDTH)
                else if (event.key === "End") commit(max)
                else return
                event.preventDefault()
            },
        },
    }
}
