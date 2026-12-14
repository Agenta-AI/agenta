import {cn} from "../../foundation/utils/cn"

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
            "box-border w-full rounded-md bg-secondary py-1.5 text-label leading-5",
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
                <span aria-hidden className="w-3 shrink-0 select-none text-center">
                    {line.kind === "add"
                        ? "+"
                        : line.kind === "remove"
                          ? "−"
                          : line.kind === "fold"
                            ? "⋯"
                            : ""}
                </span>
                <span className="min-w-0">{line.text}</span>
            </div>
        ))}
    </div>
)
