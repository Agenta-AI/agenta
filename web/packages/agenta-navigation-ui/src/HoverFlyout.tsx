import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type KeyboardEvent,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
} from "react"

import {cn, Popover, PopoverAnchor, PopoverContent} from "@agenta/ui/ui"

/** Long enough that a pass across the rail opens nothing. */
const OPEN_DELAY_MS = 150
/** Covers the gap between the icon and the flyout. */
const CLOSE_DELAY_MS = 200
/** How long a finger rests on a rail icon before its flyout opens. */
const LONG_PRESS_MS = 450

/**
 * A collapsed-rail icon whose flyout opens on hover, or on ArrowRight from the focused icon. The
 * icon keeps its own click (it navigates); the flyout stays open while the pointer is over it,
 * while focus is inside it, or while its content holds it open.
 */
export const HoverFlyout = ({
    content,
    className = "w-popover-md",
    pressOpens = false,
    children,
}: {
    /** The panel's width. */
    className?: string
    /** The icon is no link: a press opens the flyout. */
    pressOpens?: boolean
    /** `close` always closes; `hold(true)` blocks hover-out and outside-click dismissal. */
    content: (close: () => void, hold: (held: boolean) => void) => ReactNode
    children: ReactNode
}) => {
    const [open, setOpen] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const anchorRef = useRef<HTMLDivElement>(null)
    const held = useRef(false)
    const byKeyboard = useRef(false)

    const clear = () => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
    }
    const close = useCallback(() => {
        clear()
        setOpen(false)
    }, [])
    const hold = useCallback((next: boolean) => {
        held.current = next
    }, [])
    const show = (event: PointerEvent<HTMLDivElement>) => {
        // A tap fires pointerenter too; touch opens the flyout by long-press instead.
        if (event.pointerType === "touch") return
        clear()
        timer.current = setTimeout(() => setOpen(true), OPEN_DELAY_MS)
    }
    const hide = (event: PointerEvent<HTMLElement>) => {
        // A lifted finger leaves too; a touch flyout closes on an outside tap instead.
        if (event.pointerType === "touch") return
        clear()
        timer.current = setTimeout(() => {
            // Typing in the flyout's search must not lose the panel when the pointer drifts off.
            if (held.current || contentRef.current?.contains(document.activeElement)) return
            setOpen(false)
        }, CLOSE_DELAY_MS)
    }
    const focusFirst = () =>
        contentRef.current?.querySelector<HTMLElement>("input, [data-menu-item]")?.focus()
    // The keyboard path the hover path has no equivalent for: ArrowRight opens and focuses it.
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "ArrowRight") return
        event.preventDefault()
        clear()
        byKeyboard.current = true
        if (open) focusFirst()
        else setOpen(true)
    }

    // Touch has no hover: a long-press opens the flyout (TOUCH-02); a mouse keeps its right-click menu.
    const lastPointer = useRef<string>("mouse")
    const press = useRef<ReturnType<typeof setTimeout> | null>(null)
    // The click a finger lifts after a long-press opened the flyout: it must not follow the link.
    const pressed = useRef(false)
    const cancelPress = () => {
        if (press.current) clearTimeout(press.current)
        press.current = null
    }
    const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
        lastPointer.current = event.pointerType
        if (event.pointerType !== "touch") return
        cancelPress()
        pressed.current = false
        press.current = setTimeout(() => {
            pressed.current = true
            clear()
            setOpen(true)
        }, LONG_PRESS_MS)
    }
    const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
        if (lastPointer.current !== "touch") return
        event.preventDefault()
    }

    useEffect(
        () => () => {
            clear()
            cancelPress()
        },
        [],
    )

    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                if (next) setOpen(true)
                else if (!held.current) close()
            }}
        >
            <PopoverAnchor asChild>
                <div
                    ref={anchorRef}
                    onPointerEnter={show}
                    onPointerLeave={hide}
                    onClickCapture={(event) => {
                        if (!pressed.current) return
                        pressed.current = false
                        event.preventDefault()
                        event.stopPropagation()
                    }}
                    onClick={(event) => {
                        if (!pressOpens) return close()
                        clear()
                        // A press of Enter or Space has no click count.
                        byKeyboard.current = event.detail === 0
                        setOpen(true)
                    }}
                    onKeyDown={onKeyDown}
                    onPointerDown={onPointerDown}
                    onPointerUp={cancelPress}
                    onPointerCancel={cancelPress}
                    onPointerMove={(event) => {
                        if (event.pointerType === "touch") cancelPress()
                    }}
                    onContextMenu={onContextMenu}
                >
                    {children}
                </div>
            </PopoverAnchor>
            <PopoverContent
                ref={contentRef}
                side="right"
                align="start"
                className={cn("flex flex-col gap-0 p-0", className)}
                // Hover must not steal the caret; a keyboard open moves it into the flyout.
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    if (byKeyboard.current) focusFirst()
                }}
                // The press on the icon is this flyout's own.
                onInteractOutside={(event) => {
                    if (
                        pressOpens &&
                        event.target instanceof Node &&
                        anchorRef.current?.contains(event.target)
                    )
                        event.preventDefault()
                }}
                // No trigger to return to: a keyboard user goes back to the icon, a pointer user stays put.
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    if (byKeyboard.current)
                        anchorRef.current?.querySelector<HTMLElement>("a, button")?.focus()
                    byKeyboard.current = false
                }}
                onPointerEnter={clear}
                onPointerLeave={hide}
            >
                {content(close, hold)}
            </PopoverContent>
        </Popover>
    )
}
