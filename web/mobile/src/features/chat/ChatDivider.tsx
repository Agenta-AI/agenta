import type {ReactNode, Ref} from "react"

import {DIGIT_LIFT} from "@agenta/chat/assets"
import {SimpleTooltip} from "@agenta/ui/composed"
import {LIFT} from "@agenta/ui/styles"

import {cn} from "@/lib/utils"

/** A label of one line, moved to where the eye sees its middle. */
export const DIVIDER_NAME = `block min-w-0 truncate ${LIFT.detail}`

/**
 * A line across the chat with a label in the middle: a group of messages, or a note such as
 * lost history. While it sticks to the top it sits on the page color with a hairline under it.
 */
export const ChatDivider = ({
    ref,
    label,
    mark,
    at,
    ariaLabel,
    tooltip,
    role = "separator",
    sticky = false,
    stuck = false,
    className,
    ...data
}: {
    ref?: Ref<HTMLDivElement>
    label: ReactNode
    /** The 16px mark before the label. */
    mark?: ReactNode
    /** When the group started, after the label. */
    at?: string
    ariaLabel?: string
    /** The whole label, for a label the line cuts. */
    tooltip?: string
    role?: "separator" | "note"
    sticky?: boolean
    /** It is at the top now: the hairline shows. */
    stuck?: boolean
    className?: string
    "data-testid"?: string
}) => (
    <div
        ref={ref}
        role={role}
        aria-label={ariaLabel}
        data-sticky={sticky}
        data-stuck={stuck}
        {...data}
        className={cn(
            // 16px apart from the messages: 8px margin and 8px of its own page color, so it keeps
            // its size when it sticks and only the hairline comes.
            "my-2 flex min-h-10 w-full min-w-0 items-center gap-3 whitespace-nowrap bg-background py-2 text-label font-normal text-muted-foreground first:mt-0 in-data-[phone-scale]:text-meta in-data-[phone-scale]:font-normal",
            sticky && "sticky top-0 z-10",
            stuck &&
                "after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-border-muted after:content-['']",
            className,
        )}
    >
        <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
        <SimpleTooltip title={tooltip}>
            <span className="inline-flex min-w-0 max-w-[80%] items-center gap-2">
                {mark}
                <span data-part="name" className="min-w-0 truncate">
                    {label}
                </span>
            </span>
        </SimpleTooltip>
        {at ? (
            <span data-part="at" className={cn("shrink-0 text-meta tabular-nums", DIGIT_LIFT.meta)}>
                {at}
            </span>
        ) : null}
        <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
    </div>
)
