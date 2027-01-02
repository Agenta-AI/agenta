import type {ReactNode} from "react"

import {cn} from "@agenta/ui/ui"

const LINE_STYLE = {
    add: {fill: "bg-success/10", sign: "+", tone: "text-success"},
    remove: {fill: "bg-destructive/10", sign: "−", tone: "text-destructive"},
    same: {fill: "", sign: "", tone: ""},
} as const

export type DiffLineKind = keyof typeof LINE_STYLE

/** The lines of a diff inside its scroller, all as wide as the longest, so each fill reaches the end. */
export const DiffLines = ({children}: {children: ReactNode}) => (
    <div className="w-fit min-w-full">{children}</div>
)

/** One line of a diff, inside `DiffLines`. Without numbers it has no number column. */
export const DiffLine = ({
    kind,
    text,
    number,
}: {
    kind: DiffLineKind
    text: string
    /** Null keeps the column empty. */
    number?: number | null
}) => {
    const {fill, sign, tone} = LINE_STYLE[kind]
    return (
        <div className={cn("flex min-h-5", fill, number === undefined && "pl-3")}>
            {number === undefined ? null : (
                <span
                    aria-hidden
                    className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground"
                >
                    {number}
                </span>
            )}
            <span className={cn("w-4 shrink-0 select-none", tone)}>{sign}</span>
            <span className="whitespace-pre pr-3">{text}</span>
        </div>
    )
}
