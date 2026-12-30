import type {ComponentProps} from "react"

import {SimpleTooltip} from "../../composed/feedback/simple-tooltip"
import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"

import {PANE} from "./pane-metrics"

export interface PaneIconButtonProps extends Omit<
    ComponentProps<"button">,
    "aria-label" | "aria-pressed" | "disabled"
> {
    label: string
    pressed?: boolean
    shortcut?: readonly string[]
    side?: "top" | "bottom" | "left" | "right"
    /** Off, and why as the tooltip. */
    disabledReason?: string
}

/** An icon of the bar, the view header or the session header: 24px, with a tooltip. */
export function PaneIconButton({
    label,
    pressed,
    shortcut,
    side = "bottom",
    disabledReason,
    onClick,
    className,
    ...props
}: PaneIconButtonProps) {
    const off = Boolean(disabledReason)
    return (
        <SimpleTooltip
            title={disabledReason ?? label}
            side={side}
            shortcut={shortcut && !off ? [...shortcut] : undefined}
        >
            <Button
                type="button"
                variant="ghost"
                size="icon-compact"
                aria-label={label}
                aria-pressed={pressed}
                aria-disabled={off || undefined}
                onClick={off ? undefined : onClick}
                className={cn(
                    "shrink-0",
                    PANE.icon,
                    pressed && "bg-selected text-foreground",
                    off && "opacity-50",
                    className,
                )}
                {...props}
            />
        </SimpleTooltip>
    )
}
