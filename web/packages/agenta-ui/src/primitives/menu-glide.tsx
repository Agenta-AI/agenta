import {useLayoutEffect, useRef} from "react"

/** The row the fill rests on: the highlighted one (Radix, cmdk, a listbox), else the chosen one. */
const ACTIVE_ROW = ".ag-menu-row:is([data-glide-active],[data-highlighted],[data-selected=true])"
const HOME_ROW = ".ag-menu-row:is([data-state=checked],[aria-checked=true],[aria-selected=true])"
const WATCHED = ["data-highlighted", "data-selected", "aria-selected", "data-glide-active", "data-state"]

/** The row's box in the list (`.ag-glide-list` is positioned); offsets ignore the open zoom. */
const boxIn = (row: HTMLElement, list: HTMLElement) => {
    let left = 0
    let top = 0
    let node: HTMLElement | null = row
    while (node && node !== list) {
        left += node.offsetLeft
        top += node.offsetTop
        node = node.offsetParent as HTMLElement | null
    }
    return {left, top, width: row.offsetWidth, height: row.offsetHeight}
}

/**
 * One hover fill per list that glides between rows (SURF-05). Mount it as the list's first child;
 * rows keep no fill of their own (`.ag-glide-list` in surfaces.css).
 */
export function MenuGlide() {
    const ref = useRef<HTMLSpanElement>(null)

    useLayoutEffect(() => {
        const glide = ref.current
        const list = glide?.parentElement
        if (!glide || !list) return
        list.classList.add("ag-glide-list")
        let shown = false
        const resize = new ResizeObserver(() => place())

        // The pointer leaving clears the highlight; the fill rests on the last active row.
        let lastActive: HTMLElement | null = null

        const place = () => {
            const active = list.querySelector<HTMLElement>(ACTIVE_ROW)
            if (active) lastActive = active
            const resting = lastActive && list.contains(lastActive) ? lastActive : null
            const row = active ?? resting ?? list.querySelector<HTMLElement>(HOME_ROW)
            if (!row) {
                // Hidden, it drops its box at once: a fill parked on a filtered-out row would keep
                // the list scrollable past its rows.
                glide.dataset.instant = "true"
                Object.assign(glide.style, {height: "0px", transform: "translateY(0px)"})
                void glide.offsetHeight
                delete glide.dataset.instant
                glide.dataset.shown = "false"
                shown = false
                return
            }
            resize.observe(row)
            const at = boxIn(row, list)
            const geometry = {
                left: `${at.left}px`,
                width: `${at.width}px`,
                height: `${at.height}px`,
                transform: `translateY(${at.top}px)`,
            }
            // The first show only fades in: it lands on the row instead of sliding from the top.
            if (!shown) glide.dataset.instant = "true"
            Object.assign(glide.style, geometry)
            if (!shown) {
                void glide.offsetHeight
                delete glide.dataset.instant
            }
            glide.dataset.shown = "true"
            shown = true
        }

        const observer = new MutationObserver(place)
        observer.observe(list, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: WATCHED,
        })
        resize.observe(list)
        place()
        return () => {
            observer.disconnect()
            resize.disconnect()
            list.classList.remove("ag-glide-list")
        }
    }, [])

    return <span ref={ref} aria-hidden data-slot="menu-glide" className="ag-menu-glide" />
}
