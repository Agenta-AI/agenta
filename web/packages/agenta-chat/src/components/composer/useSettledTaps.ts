import {useLayoutEffect, useRef, type MouseEvent} from "react"

/** A double tap's second tap comes within this. */
const SETTLE_MS = 300

/**
 * A sheet opens under the finger, so the second tap of a double tap lands on a row of it. Taps wait
 * a moment after `view` changes; a key does not.
 */
export function useSettledTaps(view: string | null) {
    const changedAt = useRef(0)
    useLayoutEffect(() => {
        changedAt.current = performance.now()
    }, [view])
    const settling = () => performance.now() - changedAt.current < SETTLE_MS
    const drop = (event: MouseEvent) => {
        if (event.detail === 0 || !settling()) return
        event.preventDefault()
        event.stopPropagation()
    }
    return {settling, guards: {onMouseDownCapture: drop, onClickCapture: drop}}
}
