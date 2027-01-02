import {useCallback, useRef, useState, type ReactElement, type ReactNode} from "react"

import {Kbd, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"

/** A tooltip stays shut while its own menu is open, and on focus a script moved there. */
const shouldOpen = (el: HTMLElement) => {
    if (el.matches('[aria-expanded="true"]') || el.querySelector('[aria-expanded="true"]')) {
        return false
    }
    const active = document.activeElement as HTMLElement | null
    const focused = Boolean(active) && (el === active || el.contains(active))
    return !focused || el.matches(":hover") || Boolean(active?.matches(":focus-visible"))
}

/**
 * The composer's tooltip, as the board draws it: no arrow, 6px off its control, a fast fade
 * after 400ms, and aligned to the edge that keeps it inside the composer.
 */
export function ComposerTip({
    title,
    keys,
    align = "center",
    children,
}: {
    /** Empty renders the control bare. */
    title?: ReactNode
    /** Key caps after the title. */
    keys?: string[]
    align?: "start" | "center" | "end"
    /** Must accept a forwarded ref (the trigger renders asChild). */
    children: ReactElement
}) {
    const triggerRef = useRef<HTMLButtonElement>(null)
    const [open, setOpen] = useState(false)
    const onOpenChange = useCallback((next: boolean) => {
        const el = triggerRef.current
        if (next && el && !shouldOpen(el)) return
        setOpen(next)
    }, [])
    if (title == null || title === "") return children
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip open={open} onOpenChange={onOpenChange}>
                <TooltipTrigger ref={triggerRef} asChild>
                    {children}
                </TooltipTrigger>
                <TooltipContent
                    side="top"
                    align={align}
                    sideOffset={6}
                    arrow={false}
                    className="ag-tip-fade"
                >
                    {keys?.length ? (
                        <span className="flex items-center gap-1.5">
                            {title}
                            {keys.map((key) => (
                                // The tooltip lifts its text; a cap stays in the middle.
                                <Kbd key={key} className="[translate:0_var(--lift-meta)]">
                                    {key}
                                </Kbd>
                            ))}
                        </span>
                    ) : (
                        title
                    )}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
