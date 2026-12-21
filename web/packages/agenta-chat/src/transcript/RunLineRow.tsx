import type {ReactNode} from "react"

import {CollapseCaret, cn} from "@agenta/ui/ui"

const ROW =
    "-ml-1.5 relative flex h-6 w-fit max-w-full min-w-0 items-center gap-2 rounded-md border-0 bg-transparent px-1.5 text-left text-label text-muted-foreground"

/** The 24px line over a run's steps. Without `onToggle` it is plain text and opens nothing. */
export const RunLineRow = ({
    open,
    controls,
    onToggle,
    caret = true,
    children,
}: {
    open: boolean
    controls: string
    onToggle?: () => void
    /** Off while the words load: it would slide when they come. */
    caret?: boolean
    children: ReactNode
}) =>
    onToggle ? (
        <button
            type="button"
            aria-expanded={open}
            aria-controls={controls}
            onClick={onToggle}
            className={cn(
                ROW,
                "focus-ring-inset cursor-pointer transition-colors duration-[var(--duration-fast)] hover:text-foreground",
            )}
        >
            {children}
            {caret ? <CollapseCaret open={open} /> : null}
        </button>
    ) : (
        <div className={ROW}>{children}</div>
    )
