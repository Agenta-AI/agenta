import {useLayoutEffect, useRef} from "react"

/** The row the fill rests on: the highlighted one (Radix, cmdk, a listbox), else the chosen one. */
const ACTIVE_ROW = ".ag-menu-row:is([data-glide-active],[data-highlighted],[data-selected=true])"
const HOME_ROW = ".ag-menu-row:is([data-state=checked],[aria-checked=true],[aria-selected=true])"
const WATCHED = ["data-highlighted", "data-selected", "aria-selected", "data-glide-active", "data-state"]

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

        const place = () => {
            const row =
                list.querySelector<HTMLElement>(ACTIVE_ROW) ??
                list.querySelector<HTMLElement>(HOME_ROW)
            if (!row) {
                glide.dataset.shown = "false"
                shown = false
                return
            }
            const box = list.getBoundingClientRect()
            const at = row.getBoundingClientRect()
            const geometry = {
                left: `${at.left - box.left - list.clientLeft + list.scrollLeft}px`,
                width: `${at.width}px`,
                height: `${at.height}px`,
                transform: `translateY(${at.top - box.top - list.clientTop + list.scrollTop}px)`,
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
        place()
        return () => {
            observer.disconnect()
            list.classList.remove("ag-glide-list")
        }
    }, [])

    return <span ref={ref} aria-hidden data-slot="menu-glide" className="ag-menu-glide" />
}
