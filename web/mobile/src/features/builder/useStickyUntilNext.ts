import {useEffect, useState, type RefObject} from "react"

/** The nearest ancestor that scrolls up and down, or null. */
const scrollParentOf = (node: HTMLElement): HTMLElement | null => {
    for (let at = node.parentElement; at; at = at.parentElement) {
        const {overflowY} = getComputedStyle(at)
        if (overflowY === "auto" || overflowY === "scroll") return at
    }
    return null
}

/**
 * Whether a divider may stick to the top: only while the next divider of the same kind is still
 * below the view. While the next one is on screen nothing of this group sticks, and once it has
 * scrolled past above, its own group is over. Scrolling back up lets it stick again.
 */
export const useStickyUntilNext = (ref: RefObject<HTMLElement | null>, selector: string) => {
    const [sticky, setSticky] = useState(true)
    useEffect(() => {
        const node = ref.current
        const scroller = node ? scrollParentOf(node) : null
        if (!node || !scroller) return undefined
        let frame = 0
        const read = () => {
            frame = 0
            const all = Array.from(scroller.querySelectorAll<HTMLElement>(selector))
            const next = all[all.indexOf(node) + 1]
            if (!next) {
                setSticky(true)
                return
            }
            // Only while the next group is still below the view: once its divider is on screen,
            // or scrolled past above, this group no longer owns the top.
            setSticky(next.getBoundingClientRect().top >= scroller.getBoundingClientRect().bottom)
        }
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(read)
        }
        read()
        scroller.addEventListener("scroll", schedule, {passive: true})
        // New messages and late layout move the next divider without a scroll event.
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule)
        observer?.observe(scroller)
        for (const child of Array.from(scroller.children)) observer?.observe(child)
        return () => {
            scroller.removeEventListener("scroll", schedule)
            observer?.disconnect()
            cancelAnimationFrame(frame)
        }
    }, [ref, selector])
    return sticky
}
