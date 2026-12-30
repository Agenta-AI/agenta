import {useEffect, useRef, type RefObject} from "react"

/**
 * Marks a scroller with `data-more` while rows follow below, for the fade at its end. `onMove`
 * hears how many pixels are left.
 */
export const useMoreBelow = (
    scroller: RefObject<HTMLElement | null>,
    onMove?: (left: number) => void,
) => {
    const move = useRef(onMove)
    useEffect(() => {
        move.current = onMove
    })
    useEffect(() => {
        const box = scroller.current
        if (!box) return
        const read = () => {
            const left = box.scrollHeight - box.clientHeight - box.scrollTop
            box.dataset.more = String(left > 1)
            if (box.clientHeight > 0) move.current?.(left)
        }
        read()
        box.addEventListener("scroll", read, {passive: true})
        const sizes = new ResizeObserver(read)
        sizes.observe(box)
        // The content grows inside a box of a fixed height.
        if (box.firstElementChild) sizes.observe(box.firstElementChild)
        const rows = new MutationObserver(read)
        rows.observe(box, {childList: true})
        return () => {
            box.removeEventListener("scroll", read)
            sizes.disconnect()
            rows.disconnect()
        }
    }, [scroller])
}
