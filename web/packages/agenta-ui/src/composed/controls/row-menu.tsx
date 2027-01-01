import {Fragment, type ReactNode} from "react"

import {CaretRightIcon} from "../../icons/centred-icons"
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
    /** Off, and why, as a tooltip. */
    disabledReason?: string
    shortcut?: readonly string[]
    /** It moves the focus (to a name field), so it runs once the menu has closed. */
    takesFocus?: boolean
    /** Its value now ("Read"), muted at the end. */
    detail?: string
    /** It opens one more list, not an action at once: a caret at its end. */
    opensPicker?: boolean
    /** A line over it, unless it is the first row. */
    startsGroup?: boolean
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
    const option = (item: RowMenuItem) => (
        <DropdownMenuItem
            key={item.key}
            aria-description={item.disabledReason}
            variant={item.tone}
            disabled={Boolean(disabledReason ?? item.disabledReason)}
            takesFocus={item.takesFocus}
            onSelect={item.onSelect}
        >
            {item.icon}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.detail ? (
                <span className="text-meta text-muted-foreground">{item.detail}</span>
            ) : null}
            {item.shortcut ? (
                <DropdownMenuShortcut>{item.shortcut.join("")}</DropdownMenuShortcut>
            ) : null}
            {item.opensPicker ? <CaretRightIcon aria-hidden className="ml-auto size-3.5" /> : null}
        </DropdownMenuItem>
    )
    const row = (item: RowMenuItem) =>
        item.disabledReason && !disabledReason ? (
            // An item that is off takes no pointer, so what is around it has the tooltip.
            <SimpleTooltip key={item.key} title={item.disabledReason} side="bottom">
                <div className="[&+.ag-menu-row]:mt-0.5 [.ag-menu-row+&]:mt-0.5">
                    {option(item)}
                </div>
            </SimpleTooltip>
        ) : (
            option(item)
        )
    const rows = (
        <>
            {safe.map((item, index) => (
                <Fragment key={item.key}>
                    {item.startsGroup && index > 0 ? <DropdownMenuSeparator /> : null}
                    {row(item)}
                </Fragment>
            ))}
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
