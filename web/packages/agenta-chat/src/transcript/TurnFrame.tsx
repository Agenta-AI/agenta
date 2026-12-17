import {useState, type ReactNode} from "react"

import {cn} from "@agenta/ui/ui"

/** The box every turn sits in. It arrives once, and never again when its id changes. */
export const TurnFrame = ({
    from,
    arrives,
    live = false,
    watched = false,
    children,
}: {
    from: "user" | "agent"
    /** It joined a transcript that was already on screen. */
    arrives: boolean
    /** What its slot holds may change while the reader looks at it. */
    live?: boolean
    /** Its run went by while the reader looked: its cards open with a motion. */
    watched?: boolean
    children: ReactNode
}) => {
    const [arrived] = useState(arrives)
    return (
        <div
            className={cn(
                "ag-turn relative flex min-w-0 flex-col outline-none",
                from === "user" ? "items-end gap-1 pb-1 last:pb-4" : "gap-2 pb-3 @[608px]:pb-4",
                arrived && from === "user" && "ag-enter",
                live && "ag-turn-live",
                watched && "ag-turn-watched",
            )}
        >
            {children}
        </div>
    )
}
