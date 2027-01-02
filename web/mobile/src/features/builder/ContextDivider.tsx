import {useRef, type ReactNode} from "react"

import {cn, LIFT} from "@agenta/ui/styles"

import {ChatDivider} from "../chat/ChatDivider"

import {useStickyUntilNext} from "./useStickyUntilNext"

/**
 * The divider over a group of builder messages: what they were sent about, and when. It sticks to
 * the top while its messages scroll, and lets go when the next divider comes on screen.
 */
export const ContextDivider = ({
    label,
    at,
    fullLabel,
}: {
    label: ReactNode
    at?: string
    /** The whole label, for the tooltip and assistive tech. */
    fullLabel: string
}) => {
    const ref = useRef<HTMLDivElement>(null)
    const {sticky, stuck} = useStickyUntilNext(ref)
    return (
        <ChatDivider
            ref={ref}
            data-testid="builder-context-divider"
            ariaLabel={fullLabel}
            tooltip={fullLabel}
            label={
                <span className={cn("flex min-w-0", LIFT.meta)}>
                    <span className="min-w-0 truncate">{label}</span>
                    {at ? (
                        <span className="shrink-0 whitespace-pre tabular-nums"> · {at}</span>
                    ) : null}
                </span>
            }
            sticky={sticky}
            stuck={stuck}
            // The first one sits 12px under the header.
            className="mt-0 min-h-0 text-meta font-normal first:-mt-5"
        />
    )
}
