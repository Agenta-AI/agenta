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

/** One waiting dock behind the front one: a plain strip of its top edge that tints on hover. */
export const DockEdge = ({label, top, inset, zIndex, onSelect}: DockEdgeProps) => (
    <button
        type="button"
        aria-label={label}
        onClick={onSelect}
        className={cn(
            "pointer-events-auto absolute box-border flex cursor-pointer items-start overflow-hidden rounded-t-lg border border-b-0 border-solid border-border bg-background pl-3 pr-1 font-[inherit] hover:bg-accent focus-ring",
            "transition-[top,height,left,right] duration-base ease-out motion-reduce:transition-none",
        )}
        // The edge reaches down to the front dock's top border.
        style={{top, height: -top + 1, left: inset, right: inset, zIndex}}
    />
)
