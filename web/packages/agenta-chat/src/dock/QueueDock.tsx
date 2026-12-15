import {useEffect, type ReactNode} from "react"

import {cn} from "@agenta/ui/styles"

import {useDockSlot} from "./slot"

/** The queued messages as one dock of the stack. While a row is edited, a new request waits behind it. */
export const QueueDock = ({editing, children}: {editing: boolean; children: ReactNode}) => {
    const slot = useDockSlot()
    useEffect(() => {
        slot.setWorking(editing)
    }, [slot, editing])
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
