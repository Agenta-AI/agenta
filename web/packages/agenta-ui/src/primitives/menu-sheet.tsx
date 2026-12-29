import {useEffect, useRef, type ReactNode} from "react"

import * as SheetPrimitive from "@radix-ui/react-dialog"

import {cn} from "../foundation/utils/cn"

import {useLiftScope} from "./lift-scope"
import {useOpenerFocus} from "./use-opener-focus"

/** Past this share of its height, or faster than this (px/ms), a released drag closes the sheet. */
const CLOSE_SHARE = 0.3
const CLOSE_SPEED = 0.5
/** A sheet still open this long after its release stays: its dialog saves, or asks first. */
const STAYS_MS = 100
/** A drag here moves the caret or selects text. */
const FIELD = "input,textarea,[contenteditable=true]"

interface MenuSheetProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Read by screen readers; the sheet shows no title of its own. */
    title: string
    children: ReactNode
    className?: string
    /** Return focus here when the sheet closes (the trigger). */
    onCloseAutoFocus?: (event: Event) => void
    onOpenAutoFocus?: (event: Event) => void
    /** Esc before the sheet closes; `preventDefault` keeps it open. */
    onEscapeKeyDown?: (event: KeyboardEvent) => void
}

/** A menu as a bottom sheet (COMPACT-04); a long or fast drag down closes it. */
export function MenuSheet({
    open,
    onOpenChange,
    title,
    children,
    className,
    onCloseAutoFocus,
    onOpenAutoFocus,
    onEscapeKeyDown,
}: MenuSheetProps) {
    const {handlers: focusHandlers, probe} = useOpenerFocus({onOpenAutoFocus, onCloseAutoFocus})
    const sheetRef = useRef<HTMLDivElement>(null)
    const scrimRef = useRef<HTMLDivElement>(null)
    useSheetDrag(open, sheetRef, scrimRef, () => onOpenChange(false))

    const lift = useLiftScope()
    return (
        <SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
            <SheetPrimitive.Portal>
                <SheetPrimitive.Overlay
                    ref={scrimRef}
                    data-slot="menu-sheet-scrim"
                    className="ag-menu-sheet-scrim fixed inset-0 z-40 bg-overlay/60"
                />
                <SheetPrimitive.Content
                    ref={sheetRef}
                    data-slot="menu-sheet"
                    {...lift}
                    aria-describedby={undefined}
                    {...focusHandlers}
                    onEscapeKeyDown={onEscapeKeyDown}
                    className={cn(
                        "ag-menu-sheet fixed inset-x-0 bottom-0 z-50 box-border flex max-h-[85dvh] flex-col font-portal",
                        "rounded-t-xl border-0 border-t border-solid border-border bg-popover text-popover-foreground",
                        "px-1 pb-[calc(12px+env(safe-area-inset-bottom))] pt-5 outline-none",
                        className,
                    )}
                >
                    {probe}
                    <SheetPrimitive.Title className="sr-only">{title}</SheetPrimitive.Title>
                    <SheetHandle />
                    {children}
                </SheetPrimitive.Content>
            </SheetPrimitive.Portal>
        </SheetPrimitive.Root>
    )
}

/** The 36×4 grab bar, 8px from the sheet's top edge. */
export function SheetHandle() {
    return (
        <span
            aria-hidden
            data-sheet-handle
            className="absolute left-1/2 top-2 h-1 w-9 -translate-x-1/2 touch-none rounded-round bg-foreground/16"
        />
    )
}

/** The nearest scrolled element between the touch point and the sheet, if any. */
const scrolledBetween = (target: EventTarget | null, sheet: HTMLElement): boolean => {
    for (let el = target as HTMLElement | null; el && el !== sheet; el = el.parentElement) {
        if (el.scrollTop > 0) return true
    }
    return false
}

export function useSheetDrag(
    open: boolean,
    sheetRef: React.RefObject<HTMLDivElement | null>,
    scrimRef: React.RefObject<HTMLDivElement | null>,
    close: () => void,
) {
    const closeRef = useRef(close)
    closeRef.current = close

    useEffect(() => {
        if (!open) return
        let frame = 0
        let sheet: HTMLDivElement | null = null
        let start: {y: number; t: number} | null = null
        let last = {y: 0, t: 0}
        let dragging = false
        let stays: ReturnType<typeof setTimeout> | undefined

        const paint = (dy: number) => {
            if (!sheet) return
            sheet.style.transform = dy > 0 ? `translateY(${dy}px)` : ""
            const scrim = scrimRef.current
            if (scrim) scrim.style.opacity = String(1 - Math.min(1, dy / sheet.offsetHeight))
        }
        const settle = () => {
            if (!sheet) return
            sheet.dataset.settling = "true"
            paint(0)
            const node = sheet
            node.addEventListener("transitionend", () => delete node.dataset.settling, {once: true})
        }

        const onDown = (y: number, target: EventTarget | null) => {
            sheet = sheetRef.current
            if (!sheet) return
            const onHandle = !!(target as HTMLElement | null)?.closest?.("[data-sheet-handle]")
            if (!onHandle && scrolledBetween(target, sheet)) return
            if (target instanceof Element && target.closest(FIELD)) return
            start = {y, t: performance.now()}
            last = start
            dragging = false
        }
        const onMove = (y: number, event: Event) => {
            if (!start || !sheet) return
            const dy = y - start.y
            if (!dragging && dy <= 0) {
                start = null
                return
            }
            dragging = true
            event.preventDefault()
            last = {y, t: performance.now()}
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => paint(dy))
        }
        const onUp = () => {
            if (!start || !sheet) return
            // A frame queued by the last move would repaint the drag after the settle.
            cancelAnimationFrame(frame)
            const dy = last.y - start.y
            const speed = dy / Math.max(1, last.t - start.t)
            start = null
            if (!dragging) return
            dragging = false
            if (dy > sheet.offsetHeight * CLOSE_SHARE || speed > CLOSE_SPEED) {
                closeRef.current()
                clearTimeout(stays)
                stays = setTimeout(settle, STAYS_MS)
            } else settle()
        }

        const onTouchStart = (e: TouchEvent) => onDown(e.touches[0].clientY, e.target)
        const onTouchMove = (e: TouchEvent) => onMove(e.touches[0].clientY, e)
        const onPointerDown = (e: PointerEvent) => {
            if (e.pointerType === "mouse") onDown(e.clientY, e.target)
        }
        const onPointerMove = (e: PointerEvent) => {
            if (e.pointerType === "mouse") onMove(e.clientY, e)
        }

        let attached: HTMLDivElement | null = null
        // The content mounts in the portal after this effect; attach on the next frame.
        const attach = requestAnimationFrame(() => {
            const node = sheetRef.current
            if (!node) return
            attached = node
            node.addEventListener("touchstart", onTouchStart, {passive: true})
            node.addEventListener("touchmove", onTouchMove, {passive: false})
            node.addEventListener("touchend", onUp)
            node.addEventListener("pointerdown", onPointerDown)
            window.addEventListener("pointermove", onPointerMove)
            window.addEventListener("pointerup", onUp)
        })
        return () => {
            clearTimeout(stays)
            cancelAnimationFrame(attach)
            cancelAnimationFrame(frame)
            const el = attached
            el?.removeEventListener("touchstart", onTouchStart)
            el?.removeEventListener("touchmove", onTouchMove)
            el?.removeEventListener("touchend", onUp)
            el?.removeEventListener("pointerdown", onPointerDown)
            window.removeEventListener("pointermove", onPointerMove)
            window.removeEventListener("pointerup", onUp)
        }
    }, [open, scrimRef, sheetRef])
}
