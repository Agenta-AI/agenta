import {
    useEffect,
    useId,
    useRef,
    useState,
    type FocusEvent,
    type KeyboardEvent,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
} from "react"

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"

export interface HoverMenuItem {
    key: string
    icon: ReactNode
    label: string
    onSelect: () => void
}

/** The pointer rests this long on the icon before the menu opens. */
const HOVER_OPEN_MS = 150
/** The pointer may cross the gap between the icon and the menu in this time. */
const HOVER_CLOSE_MS = 200

const isMouse = (event: PointerEvent) => event.pointerType === "mouse"

const isFocusVisible = (el: Element) => {
    try {
        return el.matches(":focus-visible")
    } catch {
        return false
    }
}

// The menu leaves the focus where it is: on the icon for a keyboard, wherever it was for a
// mouse. Radix types leave this prop out, but the non-modal menu content takes it.
const keepFocus = {onOpenAutoFocus: (event: Event) => event.preventDefault()} as object

/**
 * An icon button with a menu below it (design D10). The menu opens when the mouse rests on the
 * icon and when the icon gets keyboard focus; the arrow keys then move into it. It stays open
 * while the pointer moves into it and closes a moment after the pointer leaves both. The icon
 * keeps its own click, and its tooltip stays shut while the menu is open. On touch (TOUCH-02) a
 * tap on the icon opens the menu; a tap while the menu is open runs the icon's own click.
 */
export const HoverMenuIcon = ({
    items,
    testId,
    children,
}: {
    items: readonly HoverMenuItem[]
    testId?: string
    /** The icon button. */
    children: ReactNode
}) => {
    const [open, setOpen] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const groupRef = useRef<HTMLSpanElement>(null)
    const menuId = useId()
    // The focus the menu gives back to the icon does not open the menu again.
    const refocusing = useRef(false)
    // Read on pointer down, before an outside tap closes the menu.
    const touchTap = useRef<{touch: boolean; wasOpen: boolean}>({touch: false, wasOpen: false})

    const clearTimer = () => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
    }
    useEffect(() => clearTimer, [])

    // Set at once, so the icon's tooltip, which opens in the same event, stays shut.
    const keepTooltipShut = () => groupRef.current?.setAttribute("data-menu-open", "true")
    const show = () => {
        clearTimer()
        keepTooltipShut()
        setOpen(true)
    }
    const hoverOpen = (event: PointerEvent) => {
        if (!isMouse(event)) return
        clearTimer()
        if (!open) timer.current = setTimeout(show, HOVER_OPEN_MS)
    }
    const hoverClose = (event: PointerEvent) => {
        if (!isMouse(event)) return
        clearTimer()
        timer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS)
    }
    const focusOpen = (event: FocusEvent) => {
        if (refocusing.current) {
            refocusing.current = false
            return
        }
        if (open || !isFocusVisible(event.target)) return
        // After this focus event: the menu that mounts in it would take it for a focus outside
        // and close at once.
        clearTimer()
        keepTooltipShut()
        timer.current = setTimeout(show, 0)
    }
    const notePointer = (event: PointerEvent) => {
        touchTap.current = {touch: event.pointerType === "touch", wasOpen: open}
    }
    const tapOpen = (event: MouseEvent) => {
        const tap = touchTap.current
        touchTap.current = {touch: false, wasOpen: false}
        if (!tap.touch || tap.wasOpen) return
        event.preventDefault()
        event.stopPropagation()
        show()
    }
    const enterMenu = (event: KeyboardEvent) => {
        if (!open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return
        const rows = document
            .getElementById(menuId)
            ?.querySelectorAll<HTMLElement>("[role=menuitem]:not([data-disabled])")
        const row = rows?.[event.key === "ArrowDown" ? 0 : rows.length - 1]
        if (!row) return
        event.preventDefault()
        row.focus()
    }

    return (
        <span
            ref={groupRef}
            // The icon keeps its hover fill while the pointer is in the menu.
            className="relative inline-flex shrink-0 data-[menu-open]:[&>button]:bg-accent data-[menu-open]:[&>button]:text-foreground"
            data-menu-open={open || undefined}
            data-testid={testId}
            onPointerEnter={hoverOpen}
            onPointerLeave={hoverClose}
            onPointerDownCapture={notePointer}
            onClickCapture={tapOpen}
            onFocusCapture={focusOpen}
            onKeyDown={enterMenu}
        >
            {children}
            <DropdownMenu
                open={open}
                onOpenChange={(next) => {
                    clearTimer()
                    setOpen(next)
                }}
                modal={false}
            >
                {/* Only the place the menu opens from: the icon takes every click and key. */}
                <DropdownMenuTrigger asChild>
                    <span aria-hidden className="pointer-events-none absolute inset-0" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    id={menuId}
                    align="end"
                    className="min-w-56"
                    onPointerEnter={hoverOpen}
                    onPointerLeave={hoverClose}
                    // A focus the closed menu took with it goes back to the icon.
                    onCloseAutoFocus={(event) => {
                        event.preventDefault()
                        const active = document.activeElement
                        if (active && active !== document.body) return
                        const icon = groupRef.current?.querySelector<HTMLElement>("button, a")
                        if (!icon) return
                        refocusing.current = true
                        icon.focus({preventScroll: true})
                        refocusing.current = false
                    }}
                    {...keepFocus}
                >
                    {items.map((item) => (
                        <DropdownMenuItem key={item.key} onSelect={item.onSelect} className="gap-2">
                            {item.icon}
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </span>
    )
}
