import {useRef} from "react"

import {useScrollFadeEdges} from "../../foundation/hooks/useScrollFadeEdges"
import {cn} from "../../foundation/utils/cn"
import {Badge} from "../../primitives/badge"
import {Tabs, TabsList, TabsTrigger} from "../../primitives/tabs"

import {PANE} from "./pane-metrics"
import {paneTabId} from "./PaneTabButton"

export interface PaneSegment<Id extends string> {
    id: Id
    label: string
    /** A short state after the label ("Changed by the builder"). */
    badge?: string
}

export interface PaneSegmentsProps<Id extends string> {
    /** Names the group. */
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
    useScrollFadeEdges(ref, {axis: "x"})
    return (
        <Tabs
            value={value}
            activationMode="manual"
            onValueChange={(next) => {
                const picked = segments.find((segment) => segment.id === next)
                if (picked) onChange(picked.id)
            }}
            className={cn("box-border shrink-0 px-3 pt-3", PANE.column)}
        >
            <div
                ref={ref}
                className="ag-scroll-fade-x overflow-x-auto rounded-control-lg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
                <TabsList
                    variant="track"
                    aria-label={label}
                    className="w-full min-w-max justify-start gap-0.5 p-0.5 in-data-[part-size=phone]:h-11"
                >
                    {segments.map((segment) => (
                        <TabsTrigger
                            key={segment.id}
                            value={segment.id}
                            id={paneTabId(panelId, segment.id)}
                            aria-controls={panelId}
                            data-pane-segment={segment.id}
                            className="flex-[1_0_auto] px-2 in-data-[part-size=phone]:h-10 in-data-[part-size=phone]:px-1.5"
                        >
                            {segment.label}
                            {segment.badge ? <Badge variant="info">{segment.badge}</Badge> : null}
                        </TabsTrigger>
                    ))}
                </TabsList>
            </div>
        </Tabs>
    )
}
