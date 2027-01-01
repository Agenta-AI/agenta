import * as React from "react"

import * as TooltipPrimitive from "@radix-ui/react-tooltip"
import {flushSync} from "react-dom"

import {cn} from "../foundation/utils/cn"

import {useLiftScope} from "./lift-scope"

/**
 * Tooltip — a Radix primitive in @agenta/ui, following shadcn's source conventions (no `forwardRef`, `data-slot`).
 * Re-skinned to antd's overlay: colorBgSpotlight bg, white text, borderRadius (8px), the
 * overlay shadow. antd → @agenta/ui: `title`→children, `placement`→`side`+`align`, `open`→`open`,
 * `getPopupContainer`→`container`.
 *
 * Body copy is always the small step (`text-field-sm`, 12px). Pass `shortcut` to print a
 * keyboard chord after the label.
 */

/** One key or a chord, e.g. `"Esc"` or `["⌘", "K"]`. */
export type TooltipShortcut = string | string[]

/** The keys as plain text after the label ("Files ⌥O"); `null` when there is nothing to print. */
function TooltipShortcutKeys({shortcut}: {shortcut?: TooltipShortcut}) {
    const keys = shortcut == null ? [] : Array.isArray(shortcut) ? shortcut : [shortcut]
    if (keys.length === 0) return null
    return (
        <kbd data-slot="tooltip-shortcut" className="ml-1 font-[inherit] text-[length:inherit]">
            {/* "⌘K", and "Ctrl+K" where the keys are words. */}
            {keys.join(keys.some((key) => key.length > 1) ? "+" : "")}
        </kbd>
    )
}

function TooltipProvider({
    delayDuration = 0,
    ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
    return (
        <TooltipPrimitive.Provider
            data-slot="tooltip-provider"
            delayDuration={delayDuration}
            {...props}
        />
    )
}

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
    return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
    return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/**
 * Escape closes an open tooltip and still does its own work (a view goes back, a dialog closes).
 * Radix takes the key on the document, so the tooltip has to be gone before it gets there.
 */
function EscapePassesThrough() {
    React.useEffect(() => {
        const close = (event: KeyboardEvent) => {
            // Radix's own event: every open tooltip closes on it.
            if (event.key === "Escape")
                flushSync(() => document.dispatchEvent(new CustomEvent("tooltip.open")))
        }
        window.addEventListener("keydown", close, {capture: true})
        return () => window.removeEventListener("keydown", close, {capture: true})
    }, [])
    return null
}

function TooltipContent({
    className,
    sideOffset = 4,
    container,
    shortcut,
    arrow = true,
    children,
    ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content> & {
    /** The pointer triangle; off for a tooltip aligned to an edge of its trigger. */
    arrow?: boolean
    /** Portal target. Defaults to document.body; pass an element to render inline (e.g. inside
     * a modal/scroll container, or a forced-open parity story). */
    container?: HTMLElement | null
    /** Keyboard shortcut printed after the body. */
    shortcut?: TooltipShortcut
}) {
    const lift = useLiftScope()
    return (
        <TooltipPrimitive.Portal container={container}>
            <TooltipPrimitive.Content
                data-slot="tooltip-content"
                {...lift}
                sideOffset={sideOffset}
                className={cn(
                    // font-portal: portaled to <body>, escaping the app font scope (preflight off).
                    // antd tooltip is borderless with the overlay shadow (boxShadowSecondary),
                    // colorBgSpotlight bg + white text. Deliberately more compact than antd:
                    // 12px/16px type, 6px×10px padding, 6px radius — a 28px single-line pill.
                    "z-50 box-border w-fit rounded-control-sm bg-foreground px-2.5 py-1.5 text-meta font-normal text-background shadow-overlay font-portal",
                    // Soft width cap (matches antd's default tooltip max width) — not a control dim.
                    // break-words: the cap alone can't contain an unbreakable token (an event key,
                    // an id, a URL), which otherwise runs straight out of the tooltip's background.
                    "max-w-[250px] break-words",
                    className,
                )}
                {...props}
            >
                <EscapePassesThrough />
                {children}
                <TooltipShortcutKeys shortcut={shortcut} />
                {/* Same fill as bg; Radix renders it as an SVG triangle. */}
                {arrow ? <TooltipPrimitive.Arrow className="fill-foreground" /> : null}
            </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
    )
}

export {Tooltip, TooltipTrigger, TooltipContent, TooltipProvider}
