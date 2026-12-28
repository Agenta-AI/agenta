import {
    autoscrollSpeed,
    insertionIndex,
    reorderedIds,
    sidebarReorderActiveAtom,
    type DragSlot,
} from "@agenta/navigation"
import {getDefaultStore} from "jotai"

import {PAGES_ZONE, type SidebarDropHandlers} from "./drag"

/**
 * The sidebar's drag, loaded on the first press on a movable row. It runs outside React: nothing
 * renders until the drop. The dragged row's own box moves to the new place as an empty space, the
 * rows between step aside, and a copy of the row follows the pointer.
 */

const DRAG_THRESHOLD_PX = 5
/** Past this the press was a drag, so its click dies even if nothing moved. */
const CLICK_TRAVEL_PX = 12
/** A lifted row is this much narrower than its space, so the space shows at both sides. */
const LIFTED_INSET = 16
/** How far a page hangs from the pointer over "More". */
const HIDE_OFFSET = 8
const ITEM = "[data-drag-id]"
/** The controls a row or heading IS; a press on any other control is that control's. */
const MAIN = ".ag-sb-row-main, .ag-sb-heading-main, .ag-sb-item"
const CONTROL = "input, textarea, button, [contenteditable='true']"

interface Drag {
    handlers: SidebarDropHandlers
    zone: string
    id: string
    source: HTMLElement
    /** A page from "More" has no box in the list yet: this one stands in for it. */
    standIn: HTMLElement | null
    lifted: HTMLElement
    grab: {x: number; y: number}
    origin: {x: number; y: number}
    travel: number
    scroller: HTMLElement
    peers: HTMLElement[]
    slots: DragSlot[]
    from: number
    index: number
    /** The "More" row, where a drop hides the page. */
    hide: HTMLElement | null
    hiding: boolean
    pointer: {x: number; y: number}
    frame: number | null
}

let active: Drag | null = null
let dropClick = false

const scrollerOf = (el: HTMLElement): HTMLElement =>
    el.closest<HTMLElement>("[data-sb-scroll]") ?? el.parentElement ?? el

const peersOf = (box: HTMLElement, zone: string, kind: string) =>
    [...box.querySelectorAll<HTMLElement>(`[data-drag-zone="${CSS.escape(zone)}"]`)].filter(
        (el) => el.dataset.dragKind === kind,
    )

/** The movable box a press or a focus belongs to. A heading moves its group; its rows do not. */
const itemAt = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null
    const control = target.closest(CONTROL)
    if (control && !control.matches(MAIN)) return null
    const el = target.closest<HTMLElement>(ITEM)
    if (el?.dataset.dragKind === "group" && !target.closest(".ag-sb-heading")) return null
    return el
}

/** What shows of a movable box: its first row, or its heading. */
const rowOf = (source: HTMLElement) =>
    source.querySelector<HTMLElement>(".ag-sb-row, .ag-sb-heading") ?? source

const lift = (source: HTMLElement): HTMLElement => {
    const row = rowOf(source)
    const box = row.getBoundingClientRect()
    const lifted = document.createElement("div")
    lifted.className = "ag-sb ag-sb-lifted"
    lifted.setAttribute("aria-hidden", "true")
    lifted.append(row.cloneNode(true))
    // A page is as wide as its name, so it does not hide what "More" says.
    const page = source.dataset.dragZone === PAGES_ZONE
    Object.assign(lifted.style, {
        width: page ? "max-content" : `${box.width - LIFTED_INSET}px`,
        height: `${box.height}px`,
        // The app's font variable is not on <body>.
        fontFamily: getComputedStyle(row).fontFamily,
    })
    document.body.append(lifted)
    return lifted
}

const inside = (el: HTMLElement | null, {x, y}: {x: number; y: number}) => {
    const box = el?.getBoundingClientRect()
    return Boolean(
        box && x >= box.left && x <= box.right && y >= box.top - 4 && y <= box.bottom + 8,
    )
}

/** Moves the empty space to `index` and the rows between out of its way. */
const place = (drag: Drag) => {
    const {slots, from, index, source, standIn, peers} = drag
    const own = slots[from]
    const next = slots[from + 1]
    const step = next ? next.top - own.top : own.bottom - (slots[from - 1]?.bottom ?? own.top)
    peers.forEach((peer, at) => {
        if (at === from) return
        const shift = at > from && at < index ? -step : at < from && at >= index ? step : 0
        peer.style.transform = shift && !drag.hiding ? `translateY(${shift}px)` : ""
    })
    const box = standIn ?? source
    const to = index > from ? slots[index - 1].bottom - own.bottom : slots[index].top - own.top
    box.style.transform = drag.hiding ? "" : `translateY(${to}px)`
    box.dataset.dragSource = drag.hiding ? "faded" : "space"
    if (drag.hide) drag.hide.dataset.dragHide = String(drag.hiding)
}

const targetIndex = (drag: Drag) => {
    const {scroller, pointer, slots, from} = drag
    const y = pointer.y - scroller.getBoundingClientRect().top + scroller.scrollTop
    const index = insertionIndex(slots, y)
    // The gaps on both sides of the row are its own place.
    return index === from + 1 ? from : index
}

const paint = () => {
    if (!active) return
    const drag = active
    drag.frame = null
    const {x, y} = drag.pointer
    const hiding = inside(drag.hide, drag.pointer)
    const left = hiding ? x + HIDE_OFFSET : x - drag.grab.x
    const top = hiding ? y + HIDE_OFFSET : y - drag.grab.y
    drag.lifted.style.transform = `translate(${left}px, ${top}px)`
    const box = drag.scroller.getBoundingClientRect()
    const speed = autoscrollSpeed(y, box.top, box.bottom)
    if (speed) drag.scroller.scrollTop += speed
    const index = targetIndex(drag)
    if (index !== drag.index || hiding !== drag.hiding) {
        drag.index = index
        drag.hiding = hiding
        place(drag)
    }
    if (speed) schedule()
}

const schedule = () => {
    if (active && active.frame === null) active.frame = requestAnimationFrame(paint)
}

const start = (
    source: HTMLElement,
    box: HTMLElement,
    handlers: SidebarDropHandlers,
    event: PointerEvent,
    origin: {x: number; y: number},
) => {
    const {dragZone: zone, dragId: id, dragKind: kind} = source.dataset
    if (!zone || !id || !kind) return
    const hidden = kind === "hidden"
    const peers = peersOf(box, zone, hidden ? "row" : kind)
    const canHide = zone === PAGES_ZONE && kind === "row" && peers.length > 1
    if (!hidden && peers.length < 2) return
    const list = peers[0]?.parentElement
    if (!list) return

    const rowBox = rowOf(source).getBoundingClientRect()
    const lifted = lift(source)
    let standIn: HTMLElement | null = null
    if (hidden) {
        standIn = document.createElement("div")
        standIn.className = "ag-sb-row"
        list.append(standIn)
        peers.push(standIn)
    }
    const scroller = scrollerOf(peers[0])
    const offset = scroller.scrollTop - scroller.getBoundingClientRect().top
    const slots = peers.map((peer) => {
        const rect = peer.getBoundingClientRect()
        const top = rect.top + offset
        return {
            id: peer.dataset.dragId ?? id,
            top,
            mid: top + rect.height / 2,
            bottom: top + rect.height,
        }
    })
    const from = standIn ? peers.length - 1 : peers.indexOf(source)
    active = {
        handlers,
        zone,
        id,
        source,
        standIn,
        lifted,
        grab: {x: origin.x - rowBox.left - LIFTED_INSET / 2, y: origin.y - rowBox.top},
        origin,
        travel: 0,
        scroller,
        peers,
        slots,
        from,
        index: from,
        hide: hidden || canHide ? box.querySelector<HTMLElement>("[data-drag-hide]") : null,
        hiding: false,
        pointer: {x: event.clientX, y: event.clientY},
        frame: null,
    }
    box.classList.add("ag-sb-dragging")
    source.dataset.dragSource = "faded"
    place(active)
    getDefaultStore().set(sidebarReorderActiveAtom, true)
    document.addEventListener("pointermove", onMove, {passive: false})
    document.addEventListener("pointerup", onUp)
    document.addEventListener("pointercancel", cancel)
    document.addEventListener("keydown", onEscape, true)
    schedule()
}

const end = (commit: boolean) => {
    if (!active) return
    const drag = active
    active = null
    if (drag.frame !== null) cancelAnimationFrame(drag.frame)
    document.removeEventListener("pointermove", onMove)
    document.removeEventListener("pointerup", onUp)
    document.removeEventListener("pointercancel", cancel)
    document.removeEventListener("keydown", onEscape, true)
    // A release before any frame ran still lands where the pointer is.
    const index = targetIndex(drag)
    const hiding = inside(drag.hide, drag.pointer)
    drag.lifted.remove()
    drag.standIn?.remove()
    drag.source.closest(".ag-sb")?.classList.remove("ag-sb-dragging")
    drag.scroller.closest(".ag-sb")?.classList.remove("ag-sb-dragging")
    for (const peer of [...drag.peers, drag.source]) {
        peer.style.transform = ""
        delete peer.dataset.dragSource
    }
    if (drag.hide) drag.hide.dataset.dragHide = "false"
    getDefaultStore().set(sidebarReorderActiveAtom, false)
    if (drag.travel > CLICK_TRAVEL_PX) dropClick = true
    // The click of this release comes in the same task; a later one is a new press.
    setTimeout(() => (dropClick = false))
    if (!commit) return
    if (hiding) {
        if (!drag.standIn) drag.handlers.hide(drag.id)
        return
    }
    // A page from "More" that lands outside the list stays hidden.
    if (drag.standIn && !inside(drag.scroller, drag.pointer)) return
    const ids = drag.slots.map((slot) => slot.id)
    const next = reorderedIds(ids, drag.from, index)
    if (drag.standIn || next.some((id, at) => id !== ids[at])) drag.handlers.order(drag.zone, next)
}

const track = (event: PointerEvent) => {
    if (!active) return
    active.pointer = {x: event.clientX, y: event.clientY}
    const {origin} = active
    active.travel = Math.max(
        active.travel,
        Math.hypot(event.clientX - origin.x, event.clientY - origin.y),
    )
}
const onMove = (event: PointerEvent) => {
    event.preventDefault()
    track(event)
    schedule()
}
const onUp = (event: PointerEvent) => {
    track(event)
    end(true)
}
const cancel = () => end(false)
const onEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    cancel()
}

/** Follows a press until it becomes a drag, a click or nothing. Touch scrolls and never drags. */
export const pressRow = (event: PointerEvent, box: HTMLElement, handlers: SidebarDropHandlers) => {
    if (active || event.button !== 0 || event.pointerType === "touch") return
    const source = itemAt(event.target)
    if (!source) return
    const origin = {x: event.clientX, y: event.clientY}
    const stop = () => {
        document.removeEventListener("pointermove", move)
        document.removeEventListener("pointerup", stop)
    }
    const move = (at: PointerEvent) => {
        // The press ended before this module had loaded.
        if (at.buttons === 0) return stop()
        if (Math.hypot(at.clientX - origin.x, at.clientY - origin.y) < DRAG_THRESHOLD_PX) return
        stop()
        start(source, box, handlers, at, origin)
    }
    document.addEventListener("pointermove", move)
    document.addEventListener("pointerup", stop)
}

/** Alt with Up or Down: one place, without a pointer. Returns the new place to announce. */
export const moveRow = (
    target: EventTarget | null,
    step: -1 | 1,
    box: HTMLElement,
    handlers: SidebarDropHandlers,
): {name: string; position: number; total: number} | null => {
    const el = itemAt(target)
    const {dragZone: zone, dragKind: kind} = el?.dataset ?? {}
    if (!el || !zone || !kind || kind === "hidden") return null
    const peers = peersOf(box, zone, kind)
    const ids = peers.map((peer) => peer.dataset.dragId ?? "")
    const from = peers.indexOf(el)
    const to = from + step
    if (to < 0 || to >= ids.length) return null
    handlers.order(zone, reorderedIds(ids, from, step > 0 ? to + 1 : to))
    // The browser may drop the focus of a node that React moves.
    if (target instanceof HTMLElement) requestAnimationFrame(() => target.focus())
    const name = el.querySelector(".ag-sb-name, .ag-sb-heading-main")?.textContent ?? ""
    return {name, position: to + 1, total: ids.length}
}

document.addEventListener(
    "click",
    (event) => {
        if (!dropClick) return
        dropClick = false
        event.preventDefault()
        event.stopPropagation()
    },
    true,
)
