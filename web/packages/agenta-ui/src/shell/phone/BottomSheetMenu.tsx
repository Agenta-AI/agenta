import {Fragment, type ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {CheckIcon as Check} from "../../icons/centred-icons"
import {GlideList} from "../../primitives/menu-glide"
import {MENU_ITEM} from "../../primitives/menu-item"

import {BottomSheet} from "./BottomSheet"

export interface BottomSheetMenuItem {
    /** Stable key of the entry. */
    key: string
    label: ReactNode
    /** One line under the label ("Run on a recurring schedule"). */
    description?: ReactNode
    /** A 16 px icon before the label. */
    icon?: ReactNode
    /** The sheet closes first, then this runs. */
    onSelect: () => void
    disabled?: boolean
    destructive?: boolean
    /** A choice of one: the row reads as a radio item and shows a check when on. */
    checked?: boolean
}

export interface BottomSheetMenuProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The heading of the sheet ("Add automation"). Read as the sheet's name when it is hidden. */
    title: string
    /** Shows the heading. A menu whose trigger already names it may hide it (read only). */
    showTitle?: boolean
    items: BottomSheetMenuItem[]
    /** The control that opens the menu; it gets the focus back when the menu closes. */
    trigger?: ReactNode
    /** Radix's close-focus hook, for an entry that moves the focus after the sheet closes. */
    onCloseAutoFocus?: (event: Event) => void
}

/**
 * A menu of two to five entries that start something, as a bottom sheet on a phone: a grab bar,
 * the heading and a 44px MENU_ITEM row for each entry, with a line before a destructive one.
 * No visible "Cancel": a tap on an entry acts; a tap on the dimmed page, Escape or the screen
 * reader's Close shuts it and changes nothing. A select stays a menu under its field; this is for
 * menus that start a form or an action.
 */
export const BottomSheetMenu = ({
    open,
    onOpenChange,
    title,
    showTitle = true,
    items,
    trigger,
    onCloseAutoFocus,
}: BottomSheetMenuProps) => {
    return (
        <BottomSheet
            open={open}
            onOpenChange={onOpenChange}
            title={title}
            showTitle={showTitle}
            trigger={trigger}
            onCloseAutoFocus={onCloseAutoFocus}
            hideClose
            data-testid="bottom-sheet-menu"
        >
            <GlideList role="menu" aria-label={title} className="flex flex-col px-2">
                {items.map((item, index) => (
                    <Fragment key={item.key}>
                        {item.destructive && index > 0 ? (
                            <div role="separator" className="mx-2 my-1 h-px bg-border-muted" />
                        ) : null}
                        <button
                            type="button"
                            role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                            aria-checked={item.checked}
                            disabled={item.disabled}
                            className={cn(
                                MENU_ITEM,
                                "focus-ring-inset border-0 bg-transparent in-data-[phone-scale]:gap-3 text-left font-[inherit] active:!bg-accent disabled:cursor-not-allowed disabled:opacity-50",
                                Boolean(item.description) && "min-h-row-double",
                            )}
                            onClick={() => {
                                onOpenChange(false)
                                item.onSelect()
                            }}
                        >
                            {item.icon ? (
                                <span
                                    aria-hidden
                                    className={cn(
                                        "flex shrink-0",
                                        item.destructive
                                            ? "text-destructive"
                                            : "text-muted-foreground",
                                    )}
                                >
                                    {item.icon}
                                </span>
                            ) : null}
                            <span
                                className={cn(
                                    "flex min-w-0 flex-col",
                                    !item.description &&
                                        "in-data-[phone-scale]:[translate:0_calc(-1*var(--lift-label))]",
                                )}
                            >
                                <span
                                    className={cn(
                                        "text-label in-data-[phone-scale]:font-normal",
                                        item.destructive ? "text-destructive" : "text-foreground",
                                    )}
                                >
                                    {item.label}
                                </span>
                                {item.description ? (
                                    <span className="text-meta text-muted-foreground">
                                        {item.description}
                                    </span>
                                ) : null}
                            </span>
                            {item.checked ? (
                                <Check
                                    size={16}
                                    aria-hidden
                                    className="ml-auto shrink-0 text-foreground"
                                />
                            ) : null}
                        </button>
                    </Fragment>
                ))}
            </GlideList>
        </BottomSheet>
    )
}
