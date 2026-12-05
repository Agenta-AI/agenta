import {useLayoutEffect, useState, type RefObject} from "react"

/** The tallest the list goes. */
const MAX_HEIGHT = 540
/** The list never gets shorter than this, even in a short window: it scrolls inside. */
const MIN_HEIGHT = 160
/** Below this room under the box, the list opens up even in an empty chat. */
const MIN_ROOM_BELOW = 280
/** The gap to the box (`mb-2`/`mt-2`) plus a margin to the window edge. */
const EDGE = 8 + 16

export interface ModelPanelPlacement {
    down: boolean
    maxHeight: number
}

/**
 * Where the composer's model list opens. An empty chat has the composer high up with room under
 * it, so the list opens down there; once there is a message the composer sits at the bottom and
 * it opens up. Its height is capped to the room on that side, measured when it opens and on a window resize.
 */
export const useModelPanelPlacement = (
    open: boolean,
    anchorRef: RefObject<HTMLElement | null>,
    hasTurns: boolean,
): ModelPanelPlacement => {
    const [placement, setPlacement] = useState<ModelPanelPlacement>({
        down: false,
        maxHeight: MAX_HEIGHT,
    })
    useLayoutEffect(() => {
        const anchor = anchorRef.current
        if (!open || !anchor) return
        const measure = () => {
            const rect = anchor.getBoundingClientRect()
            const below = window.innerHeight - rect.bottom - EDGE
            const above = rect.top - EDGE
            const down = !hasTurns && below >= MIN_ROOM_BELOW
            const room = Math.min(MAX_HEIGHT, down ? below : above)
            setPlacement({down, maxHeight: Math.max(MIN_HEIGHT, room)})
        }
        measure()
        // A rotated phone or a resized window moves the box while the list is open.
        window.addEventListener("resize", measure)
        return () => window.removeEventListener("resize", measure)
    }, [open, anchorRef, hasTurns])
    return placement
}
