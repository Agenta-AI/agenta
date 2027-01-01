import type {ReactNode} from "react"

import * as SheetPrimitive from "@radix-ui/react-dialog"

import {cn} from "../foundation/utils/cn"

import {useLiftScope} from "./lift-scope"
import {useOpenerFocus} from "./use-opener-focus"
import {SheetDrag} from "./use-sheet-drag"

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

/** A menu as a bottom sheet (COMPACT-04); a drag down closes it. */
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

    const lift = useLiftScope()
    return (
        <SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
            <SheetPrimitive.Portal>
                <SheetPrimitive.Overlay
                    data-slot="menu-sheet-scrim"
                    className="ag-menu-sheet-scrim fixed inset-0 z-40 bg-overlay/60"
                />
                <SheetPrimitive.Content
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
                    <SheetDrag onClose={() => onOpenChange(false)} />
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
