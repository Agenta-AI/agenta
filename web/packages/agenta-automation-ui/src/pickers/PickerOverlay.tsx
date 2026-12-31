import {useMemo, useRef, type ReactNode} from "react"

import {useIsPanePhone} from "@agenta/ui/pane"
import {
    cn,
    Popover,
    PopoverAnchor,
    PopoverContent,
    PopoverTrigger,
    SheetHandle,
    useSheetDrag,
} from "@agenta/ui/ui"
import {createPortal} from "react-dom"

/**
 * What a field's button opens: a popover at the field's width, or a bottom sheet on a phone. One
 * popover at every width, so crossing the phone edge keeps a pick in progress.
 */
export const PickerOverlay = ({
    open,
    onOpenChange,
    title,
    trigger,
    phoneFooter,
    children,
}: {
    open: boolean
    onOpenChange: (next: boolean) => void
    title: string
    /** The field's button. It takes a ref. */
    trigger: ReactNode
    /** The sheet's buttons. A popover has none: a click outside closes it. */
    phoneFooter: ReactNode
    children: ReactNode
}) => {
    const phone = useIsPanePhone()
    const field = useRef<HTMLButtonElement>(null)
    const sheet = useRef<HTMLDivElement>(null)
    const scrim = useRef<HTMLDivElement>(null)
    // The sheet hangs on the bottom edge of the window. A new anchor for each opening: Radix sets a
    // changed one only, and the button takes its place when it mounts again.
    const anchor = useMemo(
        () => ({
            current: {
                getBoundingClientRect: () =>
                    phone || !field.current
                        ? new DOMRect(0, window.innerHeight, window.innerWidth, 0)
                        : field.current.getBoundingClientRect(),
            },
        }),

        [open, phone],
    )
    useSheetDrag(open && phone, sheet, scrim, () => onOpenChange(false))
    return (
        // Modal at every width: Radix mounts other content for each kind.
        <Popover modal open={open} onOpenChange={onOpenChange}>
            <PopoverAnchor virtualRef={anchor} />
            <PopoverTrigger ref={field} asChild>
                {trigger}
            </PopoverTrigger>
            {/* In the page before the content, so the content is above it. */}
            {open
                ? createPortal(
                      <div
                          ref={scrim}
                          aria-hidden
                          className={cn(
                              "fixed inset-0 z-50 bg-overlay animate-overlay-in",
                              !phone && "hidden",
                          )}
                      />,
                      document.body,
                  )
                : null}
            <PopoverContent
                ref={sheet}
                side={phone ? "top" : "bottom"}
                align="start"
                sideOffset={phone ? 0 : 4}
                aria-label={title}
                avoidCollisions={!phone}
                collisionPadding={phone ? 0 : 16}
                data-pane-sheet={phone ? "" : undefined}
                data-part-size={phone ? "phone" : "regular"}
                className={cn(
                    "flex w-[var(--radix-popover-trigger-width)] flex-col gap-0 overflow-hidden p-0",
                    phone
                        ? "max-h-[85dvh] rounded-b-none rounded-t-xl px-2 pb-[calc(12px+env(safe-area-inset-bottom))] pt-5"
                        : // The height left at the field; the panel scrolls inside it.
                          "max-h-[calc(var(--radix-popover-content-available-height)-16px)]",
                )}
            >
                {phone ? (
                    <>
                        <SheetHandle />
                        <p aria-hidden className="m-0 px-3 pt-2 text-title text-foreground">
                            {title}
                        </p>
                    </>
                ) : null}
                {/* The same place in the tree at every width. */}
                <div key="content" className="flex min-h-0 flex-1 flex-col">
                    {children}
                </div>
                {phone ? (
                    <div className="flex shrink-0 flex-col gap-1 px-3 pt-2">{phoneFooter}</div>
                ) : null}
            </PopoverContent>
        </Popover>
    )
}
