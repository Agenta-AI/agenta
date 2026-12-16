import {useState, type ReactNode} from "react"

import {cn} from "@agenta/ui/ui"

import {ARRIVED_ANSWER_ATTR, LAST_TURN_ATTR} from "./scroll/attributes"

/** The box every turn sits in. It arrives once, and never again when its id changes. */
export const TurnFrame = ({
    from,
    last,
    arrives,
    live = false,
    arrivedAnswer,
    children,
}: {
    from: "user" | "agent"
    last: boolean
    /** It joined a transcript that was already on screen. */
    arrives: boolean
    /** What its slot holds may change while the reader looks at it. */
    live?: boolean
    /** The id of an answer that came while the reader watched; the scroll anchors to it. */
    arrivedAnswer?: string | null
    children: ReactNode
}) => {
    const [arrived] = useState(arrives)
    return (
        <div
            {...(last ? {[LAST_TURN_ATTR]: from} : {})}
            {...(arrivedAnswer ? {[ARRIVED_ANSWER_ATTR]: arrivedAnswer} : {})}
            className={cn(
                "ag-turn relative flex min-w-0 flex-col",
                from === "user" ? "items-end gap-1 pb-1 last:pb-4" : "gap-2 pb-3 @lg:pb-4",
                arrived && from === "user" && "ag-enter",
                live && "ag-turn-live",
            )}
        >
            {children}
        </div>
    )
}
