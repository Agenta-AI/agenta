import {useDelayedTrue, type DriveViewMode} from "@agenta/entities/drive"
import {cn, SkeletonBlock} from "@agenta/ui/ui"

import {GRID_COLUMNS, tileHeight} from "./tileMetrics"

/** A load shorter than this shows nothing. */
const DELAY_MS = 140
/** px of the name bars, as the board draws them. */
const NAMES = [160, 117, 196, 135, 178, 104, 147, 123]
const BAR = "bg-muted"

export function RowSkeleton({
    index,
    inset = 0,
    columns = false,
}: {
    index: number
    inset?: number
    /** The columns of the full page. */
    columns?: boolean
}) {
    return (
        <div
            aria-hidden
            className="flex h-full items-center gap-2 px-2"
            style={inset ? {paddingLeft: 8 + inset} : undefined}
        >
            <SkeletonBlock
                active={false}
                className={cn(BAR, "size-4 shrink-0 rounded-sm in-data-[phone-scale]:size-4.5")}
            />
            <SkeletonBlock
                active={false}
                className={cn(BAR, "h-2 rounded-sm")}
                style={{width: NAMES[index % NAMES.length]}}
            />
            {inset ? null : columns ? (
                <span className="ml-auto flex items-center gap-3">
                    <SkeletonBlock active={false} className={cn(BAR, "mr-6 h-2 w-16 rounded-sm")} />
                    <SkeletonBlock active={false} className={cn(BAR, "h-2 w-14 rounded-sm")} />
                    <SkeletonBlock active={false} className={cn(BAR, "mr-6 h-2 w-12 rounded-sm")} />
                </span>
            ) : (
                <SkeletonBlock active={false} className={cn(BAR, "ml-auto h-2 w-12 rounded-sm")} />
            )}
        </div>
    )
}

function TileSkeleton({touch}: {touch: boolean}) {
    return (
        <div className="flex flex-col items-center p-2" style={{height: tileHeight(touch)}}>
            <span className="flex h-14 items-center">
                <SkeletonBlock active={false} className={cn(BAR, "size-10 rounded-md")} />
            </span>
            <SkeletonBlock active={false} className={cn(BAR, "mt-3 h-2 w-16 rounded-sm")} />
            <SkeletonBlock active={false} className={cn(BAR, "mt-4 h-2 w-10 rounded-sm")} />
        </div>
    )
}

/** The view that loads, in its loaded shape. */
export function DriveSkeleton({
    view,
    page = false,
    touch = false,
    rows = 8,
}: {
    view: DriveViewMode
    page?: boolean
    touch?: boolean
    rows?: number
}) {
    const shown = useDelayedTrue(true, DELAY_MS)
    const fade = cn(
        "transition-opacity duration-[var(--duration-fast)]",
        shown ? "opacity-100" : "opacity-0",
    )
    if (view === "grid")
        return (
            <div
                role="status"
                aria-busy
                className={cn("grid gap-2 px-4 py-3", fade)}
                style={{
                    gridTemplateColumns: `repeat(${page ? GRID_COLUMNS.page : GRID_COLUMNS.pane}, minmax(0, 1fr))`,
                }}
            >
                {Array.from({length: page ? 8 : 6}, (_, index) => (
                    <TileSkeleton key={index} touch={touch} />
                ))}
            </div>
        )
    return (
        <div role="status" aria-busy className={cn("flex flex-col gap-0.5 p-2", fade)}>
            {Array.from({length: rows}, (_, index) => (
                <div key={index} className={touch ? "h-11" : "h-7.5"}>
                    <RowSkeleton index={index} columns={page} />
                </div>
            ))}
        </div>
    )
}
