import {cn} from "../../foundation/utils/cn"
import {SkeletonBlock} from "../../primitives/skeleton"
import {PART} from "../layout/part-metrics"

export interface ListRowSkeletonProps {
    lines?: 1 | 2
    /** "checkbox": a list that picks with check boxes. */
    mark?: boolean | "checkbox"
    /** A bar at the row's end: a value or a badge, or "short" for an age. */
    end?: boolean | "short"
    preview?: boolean
    /** Varies the bar widths down a list. */
    index?: number
}

const NAME_WIDTH = ["w-24", "w-32", "w-20", "w-28"] as const

/** The loading shape of `ListRow`. */
export function ListRowSkeleton({
    lines = 1,
    mark = true,
    end = false,
    preview = false,
    index = 0,
}: ListRowSkeletonProps) {
    return (
        <div data-group-row="" aria-hidden className="min-w-0 border-0">
            <div
                className={cn(
                    "box-border flex items-center",
                    preview ? PART.rowPadPreview : PART.rowPad,
                    PART.row[lines],
                )}
            >
                {mark ? (
                    <SkeletonBlock
                        shape="mark"
                        className={cn(
                            mark === "checkbox" ? "size-4 rounded-sm" : PART.mark,
                            "shrink-0",
                            preview && "self-start",
                        )}
                    />
                ) : null}
                <div className={cn("flex min-w-0 flex-1 flex-col", preview && "pt-0.75")}>
                    <span className="flex h-5 items-center">
                        <SkeletonBlock
                            className={cn("h-3", NAME_WIDTH[index % NAME_WIDTH.length])}
                        />
                    </span>
                    {lines === 2 ? (
                        <span className="flex h-4 items-center in-data-[part-size=phone]:h-4.5">
                            <SkeletonBlock className="h-2.5 w-2/5" />
                        </span>
                    ) : null}
                    {preview
                        ? (["w-full", "w-full", "w-2/3"] as const).map((width, line) => (
                              <span
                                  key={line}
                                  className={cn("flex h-5 items-center", line === 0 && "mt-0.5")}
                              >
                                  <SkeletonBlock className={cn("h-2.5", width)} />
                              </span>
                          ))
                        : null}
                </div>
                {end ? (
                    <SkeletonBlock
                        className={cn("h-3 shrink-0", end === "short" ? "w-5" : "w-14")}
                    />
                ) : null}
            </div>
        </div>
    )
}

export interface ListGroupSkeletonProps extends Omit<ListRowSkeletonProps, "index"> {
    rows: number
    /** The label line over the group. */
    label?: boolean
}

/** The loading shape of `ListGroup`. */
export function ListGroupSkeleton({rows, label = false, ...row}: ListGroupSkeletonProps) {
    return (
        <div aria-hidden className={cn("flex min-w-0 flex-col", PART.labelGap)}>
            {label ? (
                <div className={cn("flex items-center", PART.label)}>
                    <SkeletonBlock className="h-3 w-20" />
                </div>
            ) : null}
            <div className={cn("flex flex-col", PART.group, PART.rowLines)}>
                {Array.from({length: rows}, (_, index) => (
                    <ListRowSkeleton key={index} index={index} {...row} />
                ))}
            </div>
        </div>
    )
}

type FieldSkeletonControl = "input" | "scope" | "choice" | "area"

const CONTROL_HEIGHT: Record<FieldSkeletonControl, string> = {
    input: "h-control part-small:h-(--part-field)",
    scope: "h-18.5 @max-[360px]/choices:h-28.5",
    choice: "h-14.5",
    area: "h-24",
}

/** The loading shape of a form field: its label, as text when it is known, and its control. */
export function FieldSkeleton({
    label,
    control = "input",
}: {
    label?: string
    /** "scope": two choices that stack below 360px, as `ScopeSwitch` does. "choice": two in a row. */
    control?: FieldSkeletonControl
}) {
    return (
        <div aria-hidden className="flex flex-col gap-1.5">
            <span className="flex h-5 items-center text-label font-medium text-foreground">
                {label ?? <SkeletonBlock className="h-3 w-20" />}
            </span>
            <div className="@container/choices">
                <SkeletonBlock shape="soft" className={CONTROL_HEIGHT[control]} />
            </div>
        </div>
    )
}
