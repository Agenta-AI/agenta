import type {ReactNode} from "react"

import {cn} from "@agenta/ui/styles"

import {useDockSlot} from "./slot"

/** The queued messages as one dock of the stack. Every request stands in front of it. */
export const QueueDock = ({children}: {children: ReactNode}) => {
    const slot = useDockSlot()
    return (
        <section
            aria-label={slot.name}
            className={cn(slot.arrival === "swap" && "ag-dock-swap")}
            data-dock
        >
            {children}
        </section>
    )
}
