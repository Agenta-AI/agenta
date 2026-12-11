import type {ReactNode, RefObject} from "react"

import {cn, MENU_SURFACE, MenuSheet, Popover, PopoverAnchor, PopoverContent} from "@agenta/ui/ui"

/** Where a composer list opens: 6px over the composer on desktop, a bottom sheet when compact. */
/** Back to the trigger only when focus was lost; a click into the field keeps its focus. */
export function returnFocusTo(trigger: HTMLElement | null) {
    const active = document.activeElement
    if (!active || active === document.body || !active.isConnected) trigger?.focus()
}

export function ComposerPopover({
    open,
    onOpenChange,
    anchorRef,
    triggerRef,
    compact,
    title,
    children,
    focusList,
    instant = false,
    onEscapeKeyDown,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The composer shell. */
    anchorRef: RefObject<HTMLElement | null>
    triggerRef: RefObject<HTMLElement | null>
    compact: boolean
    title: string
    children: ReactNode
    /** Move focus into the list on open. */
    focusList?: () => void
    /** Opens and closes with no motion (MICRO-04: the agent list). */
    instant?: boolean
    /** Esc before the menu closes; `preventDefault` keeps it open (a filter clears first). */
    onEscapeKeyDown?: (event: KeyboardEvent) => void
}) {
    if (compact) {
        return (
            <MenuSheet
                open={open}
                onOpenChange={onOpenChange}
                title={title}
                onEscapeKeyDown={onEscapeKeyDown}
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    focusList?.()
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    returnFocusTo(triggerRef.current)
                }}
            >
                {children}
            </MenuSheet>
        )
    }
    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverAnchor virtualRef={anchorRef} />
            <PopoverContent
                side="top"
                align="start"
                sideOffset={6}
                aria-label={title}
                onEscapeKeyDown={onEscapeKeyDown}
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    focusList?.()
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    returnFocusTo(triggerRef.current)
                }}
                onInteractOutside={(event) => {
                    if (triggerRef.current?.contains(event.target as Node)) event.preventDefault()
                }}
                // Capped to the room Radix finds, so a list that flips below still fits and scrolls.
                className={cn(
                    MENU_SURFACE,
                    "flex max-h-(--radix-popover-content-available-height) w-(--radix-popper-anchor-width) flex-col",
                    instant && "animate-none!",
                )}
            >
                {children}
            </PopoverContent>
        </Popover>
    )
}
