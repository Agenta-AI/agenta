import {useEffect, useLayoutEffect, useRef, type ComponentProps} from "react"

import {cn} from "../foundation/utils/cn"

/** The row the fill rests on: the highlighted one (Radix, cmdk, a listbox), else the chosen one. */
const ACTIVE_ROW = ".ag-menu-row:is([data-glide-active],[data-highlighted],[data-selected=true])"
const HOME_ROW = [
    ".ag-menu-row:is([data-state=checked],[aria-checked=true],[aria-selected=true])",
    "[data-selected-row]",
].join()
/** Rows that are each on or off: such a list has no one chosen row. */
const TOGGLE_ROW = "[role=menuitemcheckbox],[role=switch],[aria-multiselectable=true] *"
/** Under the pointer, but no row to press: the fill goes. */
const NO_ROW = "[data-group-row],button,a,input,textarea,label"
const OFF_ROW = ":disabled,[aria-disabled=true]"
const ROW_INSET = 3 // px
const WATCHED = [
    "data-highlighted",
    "data-selected",
    "aria-selected",
    "aria-checked",
    "aria-disabled",
    "aria-busy",
    "disabled",
    "data-glide-active",
    "data-selected-row",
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

/** A row of a list in this list is that list's. */
const isRowOf = (list: HTMLElement) => (row: Element) =>
    row.parentElement?.closest(".ag-glide-list") === list

export interface MenuGlideProps {
    /** False: with no active and no chosen row it fades out; else it stays on the last active one. */
    rest?: boolean
    /** It follows the pointer itself, for rows with no highlight of their own. */
    hover?: boolean
    /** It stands 3px clear of the row's edges: rows that touch, or that touch the list's border. */
    inset?: boolean
}

/**
 * One hover fill that glides between a list's rows (SURF-05). When the pointer leaves, it goes back
 * to the chosen row. A list of plain rows is a `GlideList`; a list with a highlight of its own
 * mounts this as its first child.
 */
export function MenuGlide({rest = true, hover = false, inset = false}: MenuGlideProps = {}) {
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
            const row = event.target.closest(".ag-menu-row")
            if (row && isRowOf(list)(row)) mark(row.matches(OFF_ROW) ? null : row)
            // Over the gap between two rows it stays, so it slides to the next one.
            else if (row || list.contains(event.target.closest(NO_ROW))) mark(null)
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
        const added = !list.classList.contains("ag-glide-list")
        if (added) list.classList.add("ag-glide-list")
        let shown = false
        const resize =
            typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place())

        // The pointer leaving clears the highlight; the fill rests on the last active row.
        let lastActive: HTMLElement | null = null
        let inside = false
        const observed = new WeakSet<HTMLElement>()

        const place = () => {
            const find = (selector: string, not: string) =>
                [...list.querySelectorAll<HTMLElement>(selector)].find(
                    (each) => isRowOf(list)(each) && !each.matches(not),
                ) ?? null
            const active = find(ACTIVE_ROW, OFF_ROW)
            if (active) lastActive = active
            const home = find(HOME_ROW, TOGGLE_ROW)
            const last = rest && lastActive && list.contains(lastActive) ? lastActive : null
            const row = active ?? (inside ? (last ?? home) : (home ?? last))
            if (!row && !rest && shown) {
                // Fade out where it stands; the next hover lands on its row without a slide.
                glide.dataset.shown = "false"
                shown = false
                return
            }
            if (!row) {
                // Drop the box at once, or a fill on a filtered-out row keeps the list scrollable.
                glide.dataset.instant = "true"
                Object.assign(glide.style, {height: "0px", transform: "none"})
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
            const edge = inset ? ROW_INSET : 0
            const geometry = {
                width: `${at.width - 2 * edge}px`,
                height: `${at.height - 2 * edge}px`,
                transform: `translate(${at.left + edge}px, ${at.top + edge}px)`,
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

        const enter = () => {
            inside = true
        }
        const leave = () => {
            inside = false
            place()
        }
        list.addEventListener("pointerenter", enter)
        list.addEventListener("pointerleave", leave)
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
            list.removeEventListener("pointerenter", enter)
            list.removeEventListener("pointerleave", leave)
            if (added) list.classList.remove("ag-glide-list")
        }
    }, [rest, inset])

    return <span ref={ref} aria-hidden data-slot="menu-glide" className="ag-menu-glide" />
}

/**
 * A list of plain rows with the one hover fill. Its rows carry `ag-menu-row` (`MENU_ITEM` has it)
 * and draw no fill; the chosen row has `aria-selected`, `aria-checked` or `data-selected-row`.
 */
export function GlideList({
    inset,
    className,
    children,
    ...props
}: ComponentProps<"div"> & Pick<MenuGlideProps, "inset">) {
    return (
        <div {...props} className={cn("ag-glide-list", className)}>
            <MenuGlide hover rest={false} inset={inset} />
            {children}
        </div>
    )
}
