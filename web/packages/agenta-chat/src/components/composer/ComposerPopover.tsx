import type {ReactNode, RefObject} from "react"

import {
    cn,
    MENU_SURFACE,
    MenuSheet,
    Popover,
    PopoverAnchor,
    PopoverContent,
} from "@agenta/ui/ui"

/**
 * Where a composer list opens: over the whole composer, 6px above it, on a desktop window; a
 * bottom sheet on a compact one. The trigger lives in the bar, so a press on it is not "outside".
 */
export function ComposerPopover({
    open,
    onOpenChange,
    anchorRef,
    triggerRef,
    compact,
    title,
    children,
    focusList,
    instant,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The composer shell. */
    anchorRef: RefObject<HTMLElement | null>
    triggerRef: RefObject<HTMLElement | null>
    compact: boolean
    title: string
    children: ReactNode
    /** Move focus into the list on open (its search, or the list itself). */
    focusList?: () => void
    /** Open and close at once, with no motion (the agent list, MICRO-04). */
    instant?: boolean
}) {
    if (compact) {
        return (
            <MenuSheet
                open={open}
                onOpenChange={onOpenChange}
                title={title}
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    focusList?.()
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    triggerRef.current?.focus()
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
                motion={!instant}
                side="top"
                align="start"
                sideOffset={6}
                aria-label={title}
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    focusList?.()
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    triggerRef.current?.focus()
                }}
                onInteractOutside={(event) => {
                    if (triggerRef.current?.contains(event.target as Node)) event.preventDefault()
                }}
                // Capped to the room Radix finds, so a list that flips below still fits and scrolls.
                className={cn(
                    MENU_SURFACE,
                    "flex max-h-(--radix-popover-content-available-height) w-(--radix-popper-anchor-width) flex-col",
                )}
            >
                {children}
            </PopoverContent>
        </Popover>
    )
}
