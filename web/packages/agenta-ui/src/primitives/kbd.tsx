import * as React from "react"

import {cva, type VariantProps} from "class-variance-authority"

import {cn} from "../foundation/utils/cn"

/**
 * Kbd — shadcn's keycap in @agenta/ui (no `forwardRef`, `data-slot`). Re-skinned to the chip
 * fill (`ag-surface-chip`, no border) + colorTextSecondary. `tone="inverse"` sits on a dark or filled
 * surface (a primary button); inside a `TooltipContent` the cap flips to that tone on its own via
 * the `[data-slot=tooltip-content]` ancestor selector, so tooltip callers never pass it.
 */
const kbdVariants = cva(
    "pointer-events-none inline-flex w-fit select-none items-center justify-center gap-1 rounded font-sans font-medium leading-none whitespace-nowrap [&_svg:not([class*='size-'])]:size-3",
    {
        variants: {
            tone: {
                chip: "ag-surface-chip border-0 text-muted-foreground [[data-slot=tooltip-content]_&]:bg-background/20 [[data-slot=tooltip-content]_&]:text-inherit",
                inverse: "bg-background/20 text-inherit",
            },
            size: {
                // Fixed height = min-width, so a single glyph is a square cap and a word
                // (`Esc`) grows only sideways.
                sm: "h-4 min-w-4 px-1 text-caption",
                md: "h-5 min-w-5 px-1.5 text-caption",
            },
        },
        defaultVariants: {tone: "chip", size: "sm"},
    },
)

export interface KbdProps extends React.ComponentProps<"kbd">, VariantProps<typeof kbdVariants> {}

/** Room that puts each 11px glyph in the middle of its cap: the symbols sit high, a word low. */
const CAP_LIFT = new Map<React.ReactNode, string>([
    ["esc", "pb-px"],
    ["Esc", "pb-px"],
    ["⌘", "pt-[0.75px]"],
    ["⌥", "pt-[0.75px]"],
    ["←", "pt-[0.75px]"],
    ["→", "pt-[0.75px]"],
    ["↑", "pt-[1.15px]"],
    ["↓", "pt-[0.85px]"],
    ["↵", "pt-[3px]"],
])

function Kbd({className, tone, size, ...props}: KbdProps) {
    return (
        <kbd
            data-slot="kbd"
            className={cn(
                "box-border",
                kbdVariants({tone, size}),
                CAP_LIFT.get(props.children),
                className,
            )}
            {...props}
        />
    )
}

/** Lays several caps out as one chord, e.g. `⌘` `K`. */
function KbdGroup({className, ...props}: React.ComponentProps<"div">) {
    return (
        <kbd
            data-slot="kbd-group"
            className={cn("inline-flex items-center gap-0.5 align-middle", className)}
            {...props}
        />
    )
}

export {Kbd, KbdGroup, kbdVariants}
