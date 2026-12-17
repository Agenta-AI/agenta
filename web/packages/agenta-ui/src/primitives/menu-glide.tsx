import {useEffect, useLayoutEffect, useRef} from "react"

/** The row the fill rests on: the highlighted one (Radix, cmdk, a listbox), else the chosen one. */
const ACTIVE_ROW = ".ag-menu-row:is([data-glide-active],[data-highlighted],[data-selected=true])"
const HOME_ROW = ".ag-menu-row:is([data-state=checked],[aria-checked=true],[aria-selected=true])"
const WATCHED = [
    "data-highlighted",
    "data-selected",
    "aria-selected",
    "data-glide-active",
    "data-state",
]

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
 * One hover fill that glides between a list's rows (SURF-05); mount it as the list's first child.
 * `hover` lets it follow the pointer itself, for rows with no highlight of their own.
 * `rest={false}` fades it out when no row is active (a list with no chosen row, as the queue).
 */
export function MenuGlide({rest = true, hover = false}: {rest?: boolean; hover?: boolean} = {}) {
    const ref = useRef<HTMLSpanElement>(null)

    useEffect(() => {
        const list = ref.current?.parentElement
        if (!hover || !list) return
        let row: Element | null = null
        const mark = (next: Element | null) => {
            if (next === row) return
            row?.removeAttribute("data-glide-active")
            next?.setAttribute("data-glide-active", "true")
            row = next
        }
        const over = (event: PointerEvent) => {
            if (event.pointerType === "touch" || !(event.target instanceof Element)) return
            mark(event.target.closest(".ag-menu-row"))
        }
        const leave = () => mark(null)
        list.addEventListener("pointerover", over)
        list.addEventListener("pointerleave", leave)
        return () => {
            leave()
            list.removeEventListener("pointerover", over)
            list.removeEventListener("pointerleave", leave)
        }
    }, [hover])

    useLayoutEffect(() => {
        const glide = ref.current
        const list = glide?.parentElement
        if (!glide || !list) return
        list.classList.add("ag-glide-list")
        let shown = false
        const resize =
            typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place())

        // The pointer leaving clears the highlight; the fill rests on the last active row.
        let lastActive: HTMLElement | null = null
        const observed = new WeakSet<HTMLElement>()

        const place = () => {
            const active = list.querySelector<HTMLElement>(ACTIVE_ROW)
            if (active) lastActive = active
            const resting = rest && lastActive && list.contains(lastActive) ? lastActive : null
            const row = active ?? resting ?? list.querySelector<HTMLElement>(HOME_ROW)
            if (!row && !rest && shown) {
                // Fade out where it stands; the next hover lands on its row without a slide.
                glide.dataset.shown = "false"
                shown = false
                return
            }
            if (!row) {
                // Drop the box at once, or a fill on a filtered-out row keeps the list scrollable.
                glide.dataset.instant = "true"
                Object.assign(glide.style, {height: "0px", transform: "translateY(0px)"})
                void glide.offsetHeight
                delete glide.dataset.instant
                glide.dataset.shown = "false"
                shown = false
                return
            }
            // Once per row: an observer that reports on observe() would call back into place().
            if (!observed.has(row)) {
                observed.add(row)
                resize?.observe(row)
            }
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
        resize?.observe(list)
        place()
        return () => {
            observer.disconnect()
            resize?.disconnect()
            list.classList.remove("ag-glide-list")
        }
    }, [rest])

    return <span ref={ref} aria-hidden data-slot="menu-glide" className="ag-menu-glide" />
}
