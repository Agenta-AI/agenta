import * as React from "react"

import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    type TooltipShortcut,
    TooltipTrigger,
} from "../../primitives/tooltip"

/** A `truncate` text of the trigger does not fit. */
const isCut = (el: HTMLElement) =>
    [el, ...el.querySelectorAll<HTMLElement>(".truncate")].some(
        (each) => each.matches(".truncate") && each.scrollWidth > each.clientWidth,
    )

/**
 * A label stays shut while its own menu or popover is open, or the menu of the group it sits in
 * (`data-menu-open`, a menu that opens on hover), and on focus a script moved there after a
 * pointer click (a menu returning focus, a panel focusing its first control).
 */
const shouldOpen = (el: HTMLElement, onlyWhenCut: boolean) => {
    if (onlyWhenCut && !isCut(el)) return false
    if (el.matches('[aria-expanded="true"]') || el.querySelector('[aria-expanded="true"]')) {
        return false
    }
    if (el.closest("[data-menu-open]")) return false
    const active = document.activeElement as HTMLElement | null
    const focused = Boolean(active) && (el === active || el.contains(active))
    if (focused && !el.matches(":hover") && !active?.matches(":focus-visible")) return false
    return true
}

export interface SimpleTooltipProps {
    /** Tooltip body. Empty/undefined renders the child bare — antd `Tooltip title` semantics. */
    title?: React.ReactNode
    side?: React.ComponentProps<typeof TooltipContent>["side"]
    /** Lines the label up with an edge of the child, with no pointer triangle. */
    align?: React.ComponentProps<typeof TooltipContent>["align"]
    /** Past what stands beside the child, so the label covers none of it. */
    sideOffset?: number
    /** Keyboard shortcut printed after `title`, e.g. `["⌘", "K"]`. */
    shortcut?: TooltipShortcut
    /** Repeats a text of the child: it opens only while that text is cut. */
    onlyWhenCut?: boolean
    className?: string
    /** Must accept a forwarded ref (the trigger renders asChild). */
    children: React.ReactElement
}

/**
 * The one-liner tooltip — antd's `<Tooltip title>` shape over the Radix primitive, for the
 * common label-on-hover case. Compose the parts directly when you need controlled open state,
 * custom delays, or portalling into a specific container.
 *
 * Prefer not to hand this a child that is itself an `asChild` Radix trigger (`PopoverTrigger`,
 * `DropdownMenuTrigger`, …): both collapse onto one element and Radix composes their refs into
 * one nested chain. Wrap the inner trigger in a `<span className="inline-flex">` instead —
 * focus still reaches the tooltip, because React's `onFocus` bubbles from the child.
 *
 * Two things are known and worth not relearning:
 * - Wrapping here for EVERY caller was tried and reverted. The span becomes the flex item, so
 *   children relying on being one themselves (`ml-auto`, `min-w-0`, `truncate`) break.
 * - This trigger IS implicated in the `/evaluations` "Maximum update depth exceeded" loop:
 *   stubbing SimpleTooltip to render `children` bare makes the page render. But un-nesting the
 *   three trigger-in-trigger call sites did NOT fix it, so the nesting is not the mechanism.
 *   The live crash detaches a composed ref chain that ends in a `setState`
 *   (`dispatchSetState ← setRef ← … ← safelyDetachRef ← commitDeletionEffectsOnFiber`).
 *   Unresolved — do not assume the un-nesting above closed it.
 */
export function SimpleTooltip(props: SimpleTooltipProps) {
    return hasText(props.title) ? <SteadyTooltip {...props} /> : props.children
}

const hasText = (title: React.ReactNode) => title != null && title !== ""

/**
 * A SimpleTooltip whose title comes and goes: the child is in the same place with or without one,
 * so it stays the same DOM node and keeps the focus.
 */
export function SteadyTooltip({
    title,
    side,
    align,
    sideOffset,
    shortcut,
    onlyWhenCut = false,
    className,
    children,
}: SimpleTooltipProps) {
    const triggerRef = React.useRef<HTMLButtonElement>(null)
    const [open, setOpen] = React.useState(false)
    const handleOpenChange = React.useCallback(
        (next: boolean) => {
            const el = triggerRef.current
            if (next && el && !shouldOpen(el, onlyWhenCut)) return
            setOpen(next)
        },
        [onlyWhenCut],
    )
    return (
        <TooltipProvider delayDuration={300}>
            <Tooltip open={open} onOpenChange={handleOpenChange}>
                <TooltipTrigger ref={triggerRef} asChild>
                    {children}
                </TooltipTrigger>
                {hasText(title) ? (
                    <TooltipContent
                        side={side}
                        align={align}
                        sideOffset={sideOffset}
                        arrow={align === undefined || align === "center"}
                        shortcut={shortcut}
                        className={className}
                    >
                        {title}
                    </TooltipContent>
                ) : null}
            </Tooltip>
        </TooltipProvider>
    )
}
