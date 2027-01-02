import {useEffect, useRef, type DOMAttributes, type MouseEvent, type PointerEvent} from "react"

const HOLD_MS = 450
/** A finger that moves further than this scrolls. */
const SLOP_PX = 10

/** Press and hold on a touch screen. The click that the finger leaves behind is dropped. */
export const useHold = (onHold: () => void): DOMAttributes<HTMLElement> => {
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const from = useRef({x: 0, y: 0})
    const held = useRef(false)
    const cancel = () => clearTimeout(timer.current)
    useEffect(() => () => clearTimeout(timer.current), [])

    const hold = () => {
        cancel()
        if (held.current) return
        held.current = true
        onHold()
    }
    return {
        onPointerDown: (event: PointerEvent) => {
            cancel()
            held.current = false
            // The empty space beside what is held.
            if (!event.isPrimary || event.target === event.currentTarget) return
            from.current = {x: event.clientX, y: event.clientY}
            timer.current = setTimeout(hold, HOLD_MS)
        },
        onPointerMove: (event: PointerEvent) => {
            const {x, y} = from.current
            if (Math.hypot(event.clientX - x, event.clientY - y) > SLOP_PX) cancel()
        },
        onPointerUp: cancel,
        // A scroll takes the pointer away.
        onPointerCancel: cancel,
        // Android has a hold of its own, for its menu: this one replaces it.
        onContextMenu: (event: MouseEvent) => {
            if (event.target === event.currentTarget) return
            event.preventDefault()
            hold()
        },
        onClickCapture: (event: MouseEvent) => {
            if (!held.current) return
            held.current = false
            event.preventDefault()
            event.stopPropagation()
        },
    }
}
