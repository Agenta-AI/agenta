import {useEffect, useRef, useState, type PointerEvent, type ReactNode} from "react"

import {SimpleTooltip} from "@agenta/ui/composed"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {CaretDown} from "@phosphor-icons/react"

export interface SplitCaretItem {
    key: string
    icon: ReactNode
    label: string
    onSelect: () => void
}

/** The pointer rests this long on the icon and caret before the menu opens. */
const HOVER_OPEN_MS = 150
/** The pointer may cross the gap between the caret and the menu in this time. */
const HOVER_CLOSE_MS = 200

const isMouse = (event: PointerEvent) => event.pointerType === "mouse"

/**
 * An icon button with a small caret attached to its right (the ghost split segment of
 * `DropdownButton`). The menu opens when the mouse rests on the icon or the caret, and on a click
 * or a key on the caret (touch and keyboard). It stays open while the pointer moves into it and
 * closes a moment after the pointer leaves both. The icon keeps its own click. While the menu is
 * open the icon and the caret show no tooltip.
 */
export const SplitCaretMenu = ({
    label,
    items,
    testId,
    children,
}: {
    /** The caret's tooltip and accessible name. */
    label: string
    items: readonly SplitCaretItem[]
    testId?: string
    /** The icon button on the left of the caret. */
    children: ReactNode
}) => {
    const [open, setOpen] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    // A hover open leaves focus where it was: the menu gives it back when it closes.
    const focusBeforeHover = useRef<HTMLElement | null>(null)
    const caretRef = useRef<HTMLButtonElement>(null)

    const clearTimer = () => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
    }
    useEffect(() => clearTimer, [])

    const hoverOpen = (event: PointerEvent) => {
        if (!isMouse(event)) return
        clearTimer()
        if (open) return
        timer.current = setTimeout(() => {
            focusBeforeHover.current = document.activeElement as HTMLElement | null
            setOpen(true)
        }, HOVER_OPEN_MS)
    }
    const hoverClose = (event: PointerEvent) => {
        if (!isMouse(event)) return
        clearTimer()
        timer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS)
    }
    const changeOpen = (next: boolean) => {
        clearTimer()
        if (next) focusBeforeHover.current = null
        setOpen(next)
    }

    return (
        <span
            className="inline-flex shrink-0"
            data-menu-open={open || undefined}
            onPointerEnter={hoverOpen}
            onPointerLeave={hoverClose}
        >
            {children}
            <DropdownMenu open={open} onOpenChange={changeOpen} modal={false}>
                <SimpleTooltip title={label}>
                    <span className="inline-flex">
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon-compact"
                                aria-label={label}
                                data-testid={testId}
                                className="w-4 rounded-l-none"
                                ref={caretRef}
                                // The mouse opened the menu on its way to the caret: the click
                                // keeps it open instead of closing it.
                                onPointerDown={(event) => {
                                    if (open && isMouse(event)) event.preventDefault()
                                }}
                            >
                                <CaretDown aria-hidden size={12} />
                            </Button>
                        </DropdownMenuTrigger>
                    </span>
                </SimpleTooltip>
                <DropdownMenuContent
                    align="end"
                    className="min-w-56"
                    onPointerEnter={hoverOpen}
                    onPointerLeave={hoverClose}
                    // The same click, seen from the menu: a press on the caret is not a press outside.
                    onPointerDownOutside={(event) => {
                        if (caretRef.current?.contains(event.target as Node)) event.preventDefault()
                    }}
                    onCloseAutoFocus={(event) => {
                        const before = focusBeforeHover.current
                        if (!before) return
                        event.preventDefault()
                        focusBeforeHover.current = null
                        if (before.isConnected) before.focus({preventScroll: true})
                    }}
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
