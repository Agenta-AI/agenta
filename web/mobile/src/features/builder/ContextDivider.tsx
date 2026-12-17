import {useRef, type ReactNode} from "react"

import {ChatDivider} from "../chat/ChatDivider"

import {useStickyUntilNext} from "./useStickyUntilNext"

const DIVIDER_SELECTOR = "[data-testid=builder-context-divider]"

/**
 * The divider over a group of builder messages: what they were sent about. It sticks to the top
 * while its messages scroll, and lets go when the next divider comes on screen.
 */
export const ContextDivider = ({
    label,
    mark,
    at,
    fullLabel,
}: {
    label: ReactNode
    mark?: ReactNode
    at?: string
    /** The whole label, for the tooltip and assistive tech. */
    fullLabel: string
}) => {
    const ref = useRef<HTMLDivElement>(null)
    const {sticky, stuck} = useStickyUntilNext(ref, DIVIDER_SELECTOR)
    return (
        <ChatDivider
            ref={ref}
            data-testid="builder-context-divider"
            ariaLabel={fullLabel}
            tooltip={fullLabel}
            label={label}
            mark={mark}
            at={at}
            sticky={sticky}
            stuck={stuck}
        />
    )
}
