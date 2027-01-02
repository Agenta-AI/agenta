import type {ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {Button} from "../../primitives/button"

/**
 * The docks folded to one line on the composer's top edge (a phone): 44px show, and the composer
 * covers the last 8px. The button brings the docks back.
 */
export const DockLine = ({
    mark,
    text,
    action,
    onAction,
}: {
    /** The front dock's mark at mark-md. */
    mark?: ReactNode
    text: string
    action: string
    onAction: () => void
}) => (
    <div
        data-dock-line
        className="ag-dock-open mx-2 -mb-2 box-border flex h-13 items-center gap-2 rounded-t-lg border border-b-0 border-solid border-border bg-background pb-[9px] pl-3 pr-1"
    >
        {mark ? (
            <span aria-hidden className="flex shrink-0 items-center">
                {mark}
            </span>
        ) : null}
        <span
            role="status"
            className={cn(
                "line-clamp-2 min-w-0 flex-1 text-label font-medium text-foreground",
                LIFT.label,
            )}
        >
            {text}
        </span>
        <Button size="sm" variant="ghost" onClick={onAction}>
            {action}
        </Button>
    </div>
)
