import {useLayoutEffect, useState} from "react"

const contentWidth = (el: HTMLElement) => {
    const style = getComputedStyle(el)
    // `|| 0`: an unset padding reads "", and NaN would never fit.
    return (
        el.clientWidth -
        (parseFloat(style.paddingLeft) || 0) -
        (parseFloat(style.paddingRight) || 0)
    )
}

/**
 * Whether the table's wide columns fit in the room it has, so a list drops its low-priority
 * columns instead of scrolling sideways. Measures the table itself, not the window: an open
 * right pane or a narrow column takes room the window size does not show. Pass `ref` to
 * `ListTable` and the width its wide columns need (their `minWidth`).
 */
export const useListTableFits = (minWidth: number) => {
    const [el, ref] = useState<HTMLDivElement | null>(null)
    // The answer only, so a drag re-renders the table only when it crosses the line.
    const [fits, setFits] = useState(true)
    useLayoutEffect(() => {
        if (!el) return
        const measure = () => setFits(contentWidth(el) >= minWidth)
        // Measured before paint, so the first frame already has the right columns.
        measure()
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
    }, [el, minWidth])
    return {ref, fits}
}
