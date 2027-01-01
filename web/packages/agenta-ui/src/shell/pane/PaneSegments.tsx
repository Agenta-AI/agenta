import {useRef} from "react"

import {useScrollFadeEdges} from "../../foundation/hooks/useScrollFadeEdges"
import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {Badge} from "../../primitives/badge"
import {Tabs, TabsList, TabsTrigger} from "../../primitives/tabs"

import {usePaneLayout} from "./layoutContext"
import {PANE} from "./pane-metrics"
import {paneTabId} from "./PaneTabButton"

export interface PaneSegment<Id extends string> {
    id: Id
    label: string
    /** A short state after the label ("Changed by the builder"). */
    badge?: string
}

export interface PaneSegmentsProps<Id extends string> {
    label: string
    /** The id of the body that the segments control. */
    panelId: string
    segments: readonly PaneSegment<Id>[]
    value: Id
    onChange: (id: Id) => void
}

/** The segmented tabs at the root of Configuration. They scroll under a fade when they do not fit. */
export function PaneSegments<Id extends string>({
    label,
    panelId,
    segments,
    value,
    onChange,
}: PaneSegmentsProps<Id>) {
    const ref = useRef<HTMLDivElement>(null)
    // On a full page each one keeps its own width; in a pane they share the column.
    const full = usePaneLayout().kind === "page"
    useScrollFadeEdges(ref, {axis: "x"})
    return (
        <Tabs
            value={value}
            activationMode="manual"
            onValueChange={(next) => {
                const picked = segments.find((segment) => segment.id === next)
                if (picked) onChange(picked.id)
            }}
            className={cn("box-border shrink-0 px-4 pt-3 pb-1", PANE.column)}
        >
            <div
                ref={ref}
                className={cn(
                    "ag-scroll-fade-x overflow-x-auto rounded-lg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                    full && "w-fit max-w-full",
                )}
            >
                <TabsList
                    variant="track"
                    aria-label={label}
                    className="w-full min-w-max justify-start gap-0.5 in-data-[part-size=narrow]:h-11 in-data-[part-size=phone]:h-9 in-data-[part-size=phone]:p-0.5"
                >
                    {segments.map((segment) => (
                        <TabsTrigger
                            key={segment.id}
                            value={segment.id}
                            id={paneTabId(panelId, segment.id)}
                            aria-controls={panelId}
                            data-pane-segment={segment.id}
                            className={cn(
                                "flex-[1_0_auto] part-small:px-1.5 in-data-[part-size=narrow]:h-10 in-data-[part-size=phone]:h-8",
                                segment.id === value && "font-medium",
                            )}
                        >
                            <span
                                data-label={segment.label}
                                className={cn(
                                    PANE.tabLabel,
                                    LIFT.label,
                                    "in-data-[part-size=phone]:text-body in-data-[part-size=phone]:font-[inherit] in-data-[part-size=phone]:[translate:0_calc(-1*var(--lift-body))]",
                                )}
                            >
                                {segment.label}
                            </span>
                            {segment.badge ? <Badge variant="info">{segment.badge}</Badge> : null}
                        </TabsTrigger>
                    ))}
                </TabsList>
            </div>
        </Tabs>
    )
}
