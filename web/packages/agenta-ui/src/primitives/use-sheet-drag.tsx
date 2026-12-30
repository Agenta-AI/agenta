import {useEffect, useRef, type RefObject} from "react"

import {TOUCH_SHEET_QUERY} from "../foundation/hooks/useWindowMatch"

/** Past this share of its height, or on a flick faster than this (px/ms), a released sheet closes. */
const CLOSE_SHARE = 0.25
const FLICK_SPEED = 0.5
const FLICK_MIN_PX = 16
/** A flick is the speed of the finger's last moves, so a rest before the release ends it. */
const FLICK_MS = 100
/** Under this a touch is a tap. */
const SLOP_PX = 6
/** The strip with the grab bar, where a sheet shows no title. */
const BAR_PX = 28
/** A sheet still open this long after its release stays: its dialog saves, or asks first. */
const STAYS_MS = 100

/** A drag here moves the caret, selects text or moves the thumb. */
const OWN_DRAG = "input,textarea,[contenteditable=true],[role=slider]"
const TITLE = [
    "[data-slot=sheet-title]",
    "[data-slot=dialog-title]",
    "[data-slot=alert-dialog-title]",
    "[data-slot=phone-screen-header]",
].join()
const SCRIM = "[data-slot$=-overlay],[data-slot$=-scrim]"

/** The window where touch.css draws a menu, a select and a combobox as a bottom sheet. */
export const isTouchSheet = () => window.matchMedia(TOUCH_SHEET_QUERY).matches

/** Radix gives a menu and a select no way to close from outside: Escape is theirs. */
export const closeWithEscape = () =>
    void document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", cancelable: true}))

interface SheetDragOptions {
    /** The sheet can stay open (it saves, or asks first): it then goes back. */
    onClose: () => void
    /** False where the element is not a bottom sheet now (a panel at the side, a menu). */
    when?: () => boolean
    /** The element leaves the page at once when it closes, so the drag slides it out first. */
    slidesOut?: boolean
    /** The dimmed layer, where it does not stand right before the sheet. */
    scrim?: RefObject<HTMLElement | null>
}

/** The bar and the title drag the sheet also when its content scrolls. */
const inGrip = (y: number, sheet: HTMLElement): boolean => {
    const title = sheet.querySelector(TITLE)?.getBoundingClientRect()
    const bar = sheet.getBoundingClientRect().top + BAR_PX
    return y <= (title && title.height > 1 ? Math.max(bar, title.bottom) : bar)
}

/** What scrolls between the finger and the sheet, the sheet included. */
const scrolls = (target: Element, sheet: HTMLElement): boolean => {
    for (let el: Element | null = target; el; el = el === sheet ? null : el.parentElement) {
        if (
            el.scrollHeight > el.clientHeight + 1 &&
            /auto|scroll/.test(getComputedStyle(el).overflowY)
        )
            return true
    }
    return false
}

/** The dimmed layer stands right before the sheet, or before the box that places it. */
const scrimOf = (sheet: HTMLElement): HTMLElement | null => {
    const before = (sheet.closest("[data-slot$=-positioner]") ?? sheet).previousElementSibling
    return before instanceof HTMLElement && before.matches(SCRIM) ? before : null
}

/** A drag never presses what is under the finger. */
const swallowClick = () => {
    const stop = (event: MouseEvent) => {
        if (!event.isTrusted) return
        event.stopPropagation()
        event.preventDefault()
    }
    window.addEventListener("click", stop, {capture: true, once: true})
    setTimeout(() => window.removeEventListener("click", stop, true), 50)
}

const listen = (sheet: HTMLElement, options: () => SheetDragOptions): (() => void) => {
    let scrim: HTMLElement | null = null
    let start: {x: number; y: number} | null = null
    let moves: {y: number; t: number}[] = []
    let dragging = false
    let stays: ReturnType<typeof setTimeout> | undefined

    /** `surfaces.css` reads the state for the motion after a release. */
    const mark = (state: "moving" | "settling" | "leaving") => {
        for (const part of [sheet, scrim]) if (part) part.dataset.sheetDrag = state
    }
    const paint = (dy: number) => {
        const left = 1 - Math.min(1, dy / sheet.offsetHeight)
        sheet.style.transform = dy > 0 ? `translateY(${dy}px)` : ""
        // A sheet of touch.css draws its own dimmed layer, and reads this.
        sheet.style.setProperty("--sheet-dim", dy > 0 ? `${left * 100}%` : null)
        if (scrim) scrim.style.opacity = dy > 0 ? String(left) : ""
    }
    const settle = () => {
        mark("settling")
        paint(0)
    }
    const close = () => {
        const {onClose, slidesOut} = options()
        mark("leaving")
        if (slidesOut && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            sheet.addEventListener("transitionend", onClose, {once: true})
            paint(sheet.offsetHeight)
            return
        }
        onClose()
        stays = setTimeout(() => {
            if (sheet.isConnected && sheet.dataset.state !== "closed") settle()
        }, STAYS_MS)
    }

    const onDown = (x: number, y: number, target: EventTarget | null) => {
        start = null
        if (!(target instanceof Element) || sheet.dataset.state === "closed") return
        if (options().when?.() === false) return
        // Full screen, it is a page.
        if (sheet.offsetHeight >= window.innerHeight) return
        if (target.closest(OWN_DRAG)) return
        if (!inGrip(y, sheet) && scrolls(target, sheet)) return
        clearTimeout(stays)
        scrim = options().scrim?.current ?? scrimOf(sheet)
        start = {x, y}
        moves = [{y, t: performance.now()}]
        dragging = false
    }
    const onMove = (x: number, y: number, event: Event) => {
        if (!start) return
        const dy = y - start.y
        if (!dragging && (dy < 0 || Math.abs(x - start.x) > Math.abs(dy))) {
            start = null
            return
        }
        // From the first move, or the browser takes the drag for a scroll.
        if (event.cancelable) event.preventDefault()
        if (!dragging && dy < SLOP_PX) return
        if (!dragging) mark("moving")
        dragging = true
        moves.push({y, t: performance.now()})
        paint(Math.max(0, dy))
    }
    const onUp = (event: Event) => {
        if (!start) return
        const y = moves[moves.length - 1].y
        const dy = y - start.y
        const now = performance.now()
        const from = moves.find((move) => now - move.t < FLICK_MS)
        const flick =
            dy > FLICK_MIN_PX && !!from && (y - from.y) / Math.max(1, now - from.t) > FLICK_SPEED
        start = null
        if (!dragging) return
        dragging = false
        swallowClick()
        if (event.type !== "touchcancel" && (dy > sheet.offsetHeight * CLOSE_SHARE || flick))
            close()
        else settle()
    }

    const onTouchStart = (event: TouchEvent) => {
        const [touch, second] = event.touches
        if (!second) onDown(touch.clientX, touch.clientY, event.target)
    }
    const onTouchMove = (event: TouchEvent) => {
        const [touch] = event.touches
        onMove(touch.clientX, touch.clientY, event)
    }
    // A mouse drags the bar only: elsewhere it selects text and presses.
    const onPointerDown = (event: PointerEvent) => {
        if (event.pointerType !== "mouse" || event.button !== 0) return
        if (event.clientY > sheet.getBoundingClientRect().top + BAR_PX) return
        onDown(event.clientX, event.clientY, event.target)
    }
    const onPointerMove = (event: PointerEvent) => {
        if (event.pointerType === "mouse") onMove(event.clientX, event.clientY, event)
    }
    const onPointerUp = (event: PointerEvent) => {
        if (event.pointerType === "mouse") onUp(event)
    }

    const ending = new AbortController()
    const {signal} = ending
    sheet.addEventListener("touchstart", onTouchStart, {passive: true, signal})
    sheet.addEventListener("touchmove", onTouchMove, {passive: false, signal})
    sheet.addEventListener("touchend", onUp, {signal})
    sheet.addEventListener("touchcancel", onUp, {signal})
    sheet.addEventListener("pointerdown", onPointerDown, {signal})
    window.addEventListener("pointermove", onPointerMove, {signal})
    window.addEventListener("pointerup", onPointerUp, {signal})
    return () => {
        clearTimeout(stays)
        ending.abort()
    }
}

/**
 * Drag a bottom sheet down to close it: the one gesture of every sheet on a phone. Put it in the
 * sheet, as a direct child. The bar and the title always drag; the rows drag when they do not
 * scroll. The sheet closes past a quarter of its height or on a flick, and goes back otherwise.
 */
export function SheetDrag(options: SheetDragOptions) {
    const latest = useRef(options)
    useEffect(() => {
        latest.current = options
    })
    const probe = useRef<HTMLSpanElement>(null)
    useEffect(() => {
        const sheet = probe.current?.parentElement
        return sheet ? listen(sheet, () => latest.current) : undefined
    }, [])
    return <span ref={probe} hidden />
}
