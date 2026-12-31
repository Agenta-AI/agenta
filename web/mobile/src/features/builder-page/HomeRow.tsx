import type {ComponentProps, ReactNode} from "react"

import {IconTile} from "@agenta/ui/composed"

import {cn} from "@/lib/utils"

/** One row of the pane's home list: a two-line list row with a 32px Mark (ROW-01). */
export const HomeRow = ({
    icon,
    title,
    line,
    className,
    ...props
}: Omit<ComponentProps<"button">, "title"> & {
    icon: ReactNode
    title: string
    line?: string | null
}) => (
    <button
        type="button"
        className={cn(
            "focus-ring flex h-row-double w-full min-w-0 shrink-0 cursor-pointer items-center gap-3 rounded-md border-0 bg-transparent px-2 text-left text-foreground [font-family:inherit] hover:bg-accent",
            className,
        )}
        {...props}
    >
        <IconTile size={32} aria-hidden>
            {icon}
        </IconTile>
        <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-label">{title}</span>
            {line ? <span className="truncate text-meta text-muted-foreground">{line}</span> : null}
        </span>
    </button>
)
