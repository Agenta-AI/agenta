import type {ReactNode} from "react"

import {CaretRightIcon} from "@phosphor-icons/react"

import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
} from "../../primitives/dropdown-menu"
import {SimpleTooltip} from "../feedback/simple-tooltip"

/** One row of a ··· menu, in a list row or in the pane header. */
export interface RowMenuItem {
    key: string
    label: string
    icon?: ReactNode
    tone?: "default" | "destructive"
    onSelect: () => void
    /** Off, with this line under the label. */
    disabledReason?: string
    shortcut?: readonly string[]
    /** It opens one more list, not an action at once: a caret at its end. */
    opensPicker?: boolean
}

/** The rows of a ··· menu; destructive rows come last, after a line, whatever the order. */
export function RowMenuItems({
    items,
    disabledReason,
}: {
    items: readonly RowMenuItem[]
    /** Every row is off for this one reason, in a tooltip under the menu. */
    disabledReason?: string
}) {
    const safe = items.filter((item) => item.tone !== "destructive")
    const destructive = items.filter((item) => item.tone === "destructive")
    const row = (item: RowMenuItem) => (
        <DropdownMenuItem
            key={item.key}
            variant={item.tone}
            disabled={Boolean(disabledReason ?? item.disabledReason)}
            onSelect={item.onSelect}
        >
            {item.icon}
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{item.label}</span>
                {item.disabledReason ? (
                    <span className="text-meta">{item.disabledReason}</span>
                ) : null}
            </span>
            {item.shortcut ? (
                <DropdownMenuShortcut>{item.shortcut.join("")}</DropdownMenuShortcut>
            ) : null}
            {item.opensPicker ? <CaretRightIcon aria-hidden className="ml-auto size-3.5" /> : null}
        </DropdownMenuItem>
    )
    const rows = (
        <>
            {safe.map(row)}
            {safe.length > 0 && destructive.length > 0 ? <DropdownMenuSeparator /> : null}
            {destructive.map(row)}
        </>
    )
    return disabledReason ? (
        <SimpleTooltip title={disabledReason} side="bottom">
            <div role="group" aria-label={disabledReason}>
                {rows}
            </div>
        </SimpleTooltip>
    ) : (
        rows
    )
}
