import {cn} from "../../foundation/utils/cn"

export type DiffLine =
    | {kind: "add" | "remove" | "same"; text: string}
    /** Unchanged lines folded away: "12 unchanged lines", with ⋯ in the gutter. */
    | {kind: "fold"; text: string}

/**
 * The one diff look in a dock: mono text-code in a gray box, removed lines red with −, added lines
 * green with +, no row fills or gutter bars. It scrolls past `maxHeight`.
 */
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
            "ag-list-fade box-border w-full overflow-auto rounded-md bg-secondary py-1.5 font-mono text-code font-medium leading-5",
            className,
        )}
        style={maxHeight ? {maxHeight} : undefined}
    >
        {lines.map((line, index) => (
            <div
                key={index}
                className={cn(
                    "flex min-w-0 gap-2.5 whitespace-pre-wrap break-words px-3",
                    line.kind === "add" && "text-success",
                    line.kind === "remove" && "text-destructive",
                    line.kind === "fold" && "text-muted-foreground",
                )}
            >
                <span aria-hidden className="w-2 shrink-0 select-none">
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
