import {useEffect, useState, type RefObject} from "react"

import {stuckHeadInset} from "./scrollHeads"

/** Which edges of a scroll box hide more content; drives the `.ag-list-fade` masks. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, deps: readonly unknown[] = []) {
    const [edges, setEdges] = useState({top: false, bottom: false})
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const measure = () => {
            const below = el.scrollHeight - el.clientHeight - el.scrollTop
            const top = el.scrollTop > 0
            const bottom = below > 1
            // A fade as tall as what it hides: a list 4px from its end does not wash out its last row.
            el.style.setProperty("--ag-fade-top", `${Math.min(Math.max(el.scrollTop, 0), 24)}px`)
            el.style.setProperty("--ag-fade-bottom", `${Math.min(Math.max(below, 0), 24)}px`)
            el.style.setProperty("--ag-fade-inset", `${stuckHeadInset(el)}px`)
            el.style.setProperty("--ag-scrollbar", `${el.offsetWidth - el.clientWidth}px`)
            setEdges((prev) => (prev.top === top && prev.bottom === bottom ? prev : {top, bottom}))
        }
        measure()
        el.addEventListener("scroll", measure, {passive: true})
        const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
        resize?.observe(el)
        return () => {
            el.removeEventListener("scroll", measure)
            resize?.disconnect()
        }
    }, [ref, ...deps])
    return edges
}
