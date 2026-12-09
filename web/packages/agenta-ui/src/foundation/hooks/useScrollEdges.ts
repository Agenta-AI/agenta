import {useEffect, useState, type RefObject} from "react"

/** Which edges of a scroll box hide more content; drives the `.ag-scroll-fade` masks. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, deps: readonly unknown[] = []) {
    const [edges, setEdges] = useState({top: false, bottom: false})
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const measure = () => {
            const top = el.scrollTop > 0
            const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1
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
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ref, ...deps])
    return edges
}
