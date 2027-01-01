import {cn} from "../../foundation/utils/cn"
import {DotsIcon} from "../../icons"

export type DiffLine =
    | {kind: "add" | "remove" | "same"; text: string}
    /** Unchanged lines folded away: "12 unchanged lines", with ⋯ in the gutter. */
    | {kind: "fold"; text: string}

/** The dock diff; only a box with `maxHeight` scrolls, so an inline one never traps the wheel. */
export const DiffBox = ({
    lines,
    className,
    maxHeight,
}: {
    lines: DiffLine[]
    className?: string
    maxHeight?: number
}) => (
    <div
        className={cn(
            "box-border w-full rounded-md bg-secondary py-1.5 text-label leading-5 in-data-[phone-scale]:text-(length:--text-meta)",
            maxHeight && "ag-list-fade overflow-auto",
            className,
        )}
        style={maxHeight ? {maxHeight} : undefined}
    >
        {lines.map((line, index) => (
            <div
                key={index}
                className={cn(
                    "flex min-w-0 gap-2 whitespace-pre-wrap break-words px-2",
                    line.kind === "add" && "text-success",
                    line.kind === "remove" && "text-destructive",
                    line.kind === "fold" && "text-muted-foreground",
                )}
            >
                <span
                    aria-hidden
                    data-gutter={line.kind}
                    className="flex h-5 w-3 shrink-0 select-none items-center justify-center"
                >
                    {line.kind === "add" ? (
                        "+"
                    ) : line.kind === "remove" ? (
                        "−"
                    ) : line.kind === "fold" ? (
                        <DotsIcon className="size-3" />
                    ) : null}
                </span>
                <span className="min-w-0">{line.text}</span>
            </div>
        ))}
    </div>
)
