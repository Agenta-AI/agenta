import {useLayoutEffect, useRef, useState} from "react"

import {cn} from "@agenta/ui/ui"
import {useReducedMotion} from "motion/react"

const FAST_MS = 120
const BASE_MS = 200
const EASE_OUT = "cubic-bezier(0.2, 0.8, 0.2, 1)"

/**
 * Words that change in place: the old ones fade out, the new ones fade in, and the width eases, so
 * whatever stands after them glides. A change that lands mid-swap waits for the words to leave.
 */
export const SwapWords = ({text, className}: {text: string; className?: string}) => {
    const reduced = useReducedMotion()
    const [shown, setShown] = useState(text)
    const ref = useRef<HTMLSpanElement>(null)
    const fromWidth = useRef<number | null>(null)

    useLayoutEffect(() => {
        const box = ref.current
        if (text === shown) return
        if (reduced || !box || typeof box.animate !== "function") {
            setShown(text)
            return
        }
        const out = box.animate([{opacity: 1}, {opacity: 0}], {duration: FAST_MS, fill: "forwards"})
        let live = true
        void out.finished.then(
            () => {
                if (!live) return
                fromWidth.current = box.offsetWidth
                setShown(text)
            },
            () => undefined,
        )
        return () => {
            live = false
            out.cancel()
        }
    }, [text, shown, reduced])

    useLayoutEffect(() => {
        const box = ref.current
        const before = fromWidth.current
        if (!box || before === null) return
        fromWidth.current = null
        box.animate([{opacity: 0}, {opacity: 1}], {duration: FAST_MS, easing: EASE_OUT})
        box.animate([{width: `${before}px`}, {width: `${box.offsetWidth}px`}], {
            duration: BASE_MS,
            easing: EASE_OUT,
        })
    }, [shown])

    return (
        <span ref={ref} title={shown} className={cn("block min-w-0 truncate", className)}>
            {shown}
        </span>
    )
}
