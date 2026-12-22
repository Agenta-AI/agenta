import {useEffect, useRef, useState, type ReactNode} from "react"

import {cn} from "@agenta/ui/styles"

import {ContentRail} from "@/components/ContentRail"

export interface StackedDock {
    key: string
    /** The dock, in its own `px-4 pt-3` frame; `front` is false while it waits behind. */
    render: (front: boolean) => ReactNode
    /** What a card behind shows when it lifts: a 16px Mark and a short title. */
    peek: ReactNode
    /** The run waits on it: when it appears it comes to the front. */
    gate?: boolean
}

/** Two cards behind at most: deeper edges are unreadable slivers. */
const MAX_BEHIND = 2
/** Each card behind shows this much above the one in front of it, and is inset this much a side. */
const EDGE_STEP = 6
const EDGE_INSET = 8
/** A lifted card rises above the stack by this much, enough for its Mark and title. */
const LIFT = 28
/** The card's top within the dock's frame (`pt-3`). */
const CARD_TOP = 12

/** The docks above the composer as one stack: one card in front, up to two behind as edges. */
export const DockStack = ({
    docks,
    front,
    onFrontChange,
}: {
    docks: StackedDock[]
    front?: string | null
    onFrontChange?: (key: string) => void
}) => {
    const [ownFront, setOwnFront] = useState<string | null>(null)
    const [lifted, setLifted] = useState<string | null>(null)
    const frontChange = useRef(onFrontChange)
    useEffect(() => {
        frontChange.current = onFrontChange
    })
    // A gate that appears comes to the front, even over a card the user brought up.
    const gateKeys = docks
        .filter((dock) => dock.gate)
        .map((dock) => dock.key)
        .join("\n")
    const seenGates = useRef<Set<string>>(new Set())
    useEffect(() => {
        const keys = gateKeys ? gateKeys.split("\n") : []
        const fresh = keys.find((key) => !seenGates.current.has(key))
        seenGates.current = new Set(keys)
        if (!fresh) return
        setOwnFront(fresh)
        frontChange.current?.(fresh)
    }, [gateKeys])
    if (docks.length === 0) return null
    const frontKey = front === undefined ? ownFront : front
    const frontIndex = Math.max(
        0,
        docks.findIndex((dock) => dock.key === frontKey),
    )
    const behind = Array.from(
        {length: Math.min(docks.length - 1, MAX_BEHIND)},
        (_, i) => docks[(frontIndex + 1 + i) % docks.length],
    )
    const bringForward = (key: string) => {
        setLifted(null)
        setOwnFront(key)
        onFrontChange?.(key)
    }

    return (
        <div className="relative shrink-0">
            {docks.map((dock, index) => (
                // The animation runs each time the card shows, so a card coming forward rises.
                <div key={dock.key} className={index === frontIndex ? "ag-dock-front" : "hidden"}>
                    {dock.render(index === frontIndex)}
                </div>
            ))}
            {behind.length > 0 ? (
                <div className="pointer-events-none absolute inset-x-0 top-0 z-10 px-4">
                    <ContentRail>
                        <div className="relative">
                            {behind.map((dock, i) => {
                                const depth = i + 1
                                const up = lifted === dock.key
                                const top = up ? -LIFT : CARD_TOP - EDGE_STEP * depth
                                const inset = up ? EDGE_INSET : EDGE_INSET * depth
                                return (
                                    // Keyed by its dock, so a card sent back fades in as an edge.
                                    <button
                                        key={dock.key}
                                        type="button"
                                        onMouseEnter={() => setLifted(dock.key)}
                                        onMouseLeave={() => setLifted(null)}
                                        onFocus={() => setLifted(dock.key)}
                                        onBlur={() => setLifted(null)}
                                        onClick={() => bringForward(dock.key)}
                                        className={cn(
                                            "ag-dock-edge pointer-events-auto absolute box-border flex cursor-pointer items-start overflow-hidden rounded-t-lg border border-b-0 border-solid border-border bg-background px-3 pt-1.5 text-left font-[inherit] focus-ring",
                                            "transition-[top,height,left,right] duration-[var(--duration-base)] ease-[var(--ease-out)] motion-reduce:transition-none",
                                        )}
                                        style={{
                                            top,
                                            height: CARD_TOP - top,
                                            left: inset,
                                            right: inset,
                                            zIndex: up ? MAX_BEHIND + 1 : MAX_BEHIND - i,
                                        }}
                                    >
                                        {/* The title names the button, so a screen reader hears which card it brings up. */}
                                        <span
                                            className={cn(
                                                "flex min-w-0 items-center gap-2 text-meta text-muted-foreground transition-opacity duration-[var(--duration-fast)] motion-reduce:transition-none",
                                                up ? "opacity-100" : "opacity-0",
                                            )}
                                        >
                                            {dock.peek}
                                        </span>
                                    </button>
                                )
                            })}
                        </div>
                    </ContentRail>
                </div>
            ) : null}
        </div>
    )
}
