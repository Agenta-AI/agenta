/** Chat chrome the transcript and the agent marks share. */
import type {ReactNode} from "react"

import {cn} from "../../../foundation/utils/cn"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "../../../primitives/tooltip"

/** The 24px round icon avatar the bubbles used. */
export const ChatBubbleAvatar = ({icon, className}: {icon: ReactNode; className?: string}) => (
    <span
        className={cn(
            "flex size-6 items-center justify-center rounded-md",
            "bg-secondary text-muted-foreground",
            className,
        )}
    >
        {icon}
    </span>
)

/** One toolbar icon button with its tooltip. */
export const ChatActionIconButton = ({
    label,
    icon,
    onClick,
    tooltip = true,
    pressed,
    tooltipText,
    disabled,
}: {
    label: string
    icon: ReactNode
    onClick: () => void
    /** Drop the hover tooltip where the icon already says it. `label` still names the button. */
    tooltip?: boolean
    /** A toggle's state: set, the button reads as on (`aria-pressed`, full text color). */
    pressed?: boolean
    /** What the tooltip shows instead of `label`. */
    tooltipText?: string
    disabled?: boolean
}) => {
    const button = (
        <button
            type="button"
            aria-label={label}
            aria-pressed={pressed}
            onClick={onClick}
            disabled={disabled}
            className={cn(
                // control-xs (24px) on every screen (SIZE-01). `p-0` is load-bearing: the UA sheet
                // gives a button side padding that squashes the glyph.
                "focus-ring flex size-control-xs shrink-0 cursor-pointer items-center justify-center rounded-control-sm border-0 p-0",
                "bg-transparent text-muted-foreground transition-colors",
                "hover:bg-accent hover:text-foreground",
                pressed && "text-foreground",
                "disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground",
            )}
        >
            {icon}
        </button>
    )
    if (!tooltip) return button
    return (
        <TooltipProvider delayDuration={300}>
            <Tooltip>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent className="max-w-64 break-words">
                    {tooltipText || label}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
