import {cn} from "../../foundation/utils/cn"

export interface DockEdgeProps {
    /** Names the dock behind this edge; the edge itself shows nothing. */
    label: string
    /** Offset above the front dock, in px (negative). */
    top: number
    /** Inset from each side, in px. */
    inset: number
    zIndex: number
    onSelect: () => void
}

/**
 * One waiting dock behind the front one: a plain strip of its top edge. Under the pointer it
 * lifts 4px and tints, and the edges behind it lift with it.
 */
export const DockEdge = ({label, top, inset, zIndex, onSelect}: DockEdgeProps) => (
    <button
        type="button"
        aria-label={label}
        onClick={onSelect}
        data-top={top}
        className={cn(
            "pointer-events-auto absolute box-border cursor-pointer rounded-t-lg border border-b-0 border-solid border-border bg-background p-0 font-[inherit] focus-ring",
            // The tint lies over the solid fill, so the edge behind never shows through it.
            "after:absolute after:inset-0 after:rounded-t-lg after:transition-colors after:duration-fast after:content-[''] hover:after:bg-accent",
            "[--lift:0px] hover:[--lift:4px] focus-visible:[--lift:4px] [button:hover~&]:[--lift:4px]",
            // The last edge takes the pointer a little above itself: 6px alone is hard to hit.
            "last:before:absolute last:before:inset-x-0 last:before:-top-1.5 last:before:h-1.5 last:before:content-['']",
            "transition-[top,height,left,right] duration-base ease-out motion-reduce:transition-none",
        )}
        // The edge ends above the front dock's top border, so the line between the two shows.
        style={{
            top: `calc(${top}px - var(--lift))`,
            height: `calc(${-top}px + var(--lift))`,
            left: inset,
            right: inset,
            zIndex,
        }}
    />
)
