import type {ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"

export interface DockEdgeProps {
    /** Names the dock behind this edge, for a screen reader. */
    label: string
    /** Offset above the front dock, in px (negative). */
    top: number
    /** Inset from each side, in px. */
    inset: number
    zIndex: number
    /** Risen: the content shows. */
    up: boolean
    onRise: (up: boolean) => void
    onSelect: () => void
    children?: ReactNode
}

/** One waiting dock behind the front one, drawn as a strip of its top edge. */
export const DockEdge = ({
    label,
    top,
    inset,
    zIndex,
    up,
    onRise,
    onSelect,
    children,
}: DockEdgeProps) => (
    <button
        type="button"
        aria-label={label}
        onMouseEnter={() => onRise(true)}
        onMouseLeave={() => onRise(false)}
        onFocus={() => onRise(true)}
        onBlur={() => onRise(false)}
        onClick={onSelect}
        className={cn(
            "pointer-events-auto absolute box-border flex cursor-pointer items-start overflow-hidden rounded-t-lg border border-b-0 border-solid border-border bg-background px-3 pt-1.5 text-left font-[inherit] focus-ring",
            "transition-[top,height,left,right] duration-base ease-out motion-reduce:transition-none",
        )}
        // The edge reaches down to the front dock's top border.
        style={{top, height: -top + 1, left: inset, right: inset, zIndex}}
    >
        <span
            aria-hidden
            className={cn(
                "flex min-w-0 flex-1 items-center gap-2 text-meta text-foreground transition-opacity duration-fast motion-reduce:transition-none",
                up ? "opacity-100" : "opacity-0",
            )}
        >
            {children}
        </span>
    </button>
)
