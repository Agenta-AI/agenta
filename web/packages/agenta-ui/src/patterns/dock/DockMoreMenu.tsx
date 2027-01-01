import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {X} from "@phosphor-icons/react"

import {IconTile} from "../../composed/layout/icon-tile"
import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {CheckIcon} from "../../icons"
import {Button} from "../../primitives/button"
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger} from "../../primitives/sheet"
import {Switch} from "../../primitives/switch"

/** One entry of a dock's ··· menu. */
export interface DockMenuItem {
    label: string
    onSelect: () => void
    /** On or off: a check, or a switch when `toggle` is set. Undefined: an action. */
    checked?: boolean
    /** Draws `checked` as a switch (Always allow). */
    toggle?: boolean
    /** A second line under the label (what the choice does). */
    description?: ReactNode
    /** An icon, drawn in a 32px tile in the phone sheet. */
    icon?: ReactNode
    /** An icon that only the phone sheet draws. */
    sheetIcon?: ReactNode
    /** A line above the entry when an entry comes before it. */
    divider?: boolean
}

export interface DockMoreMenuProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Phone: a bottom sheet with the dock's header. Otherwise a dropdown under the trigger. */
    sheet: boolean
    trigger: ReactNode
    /** The sheet's accessible name ("Weekly digest · another session"). */
    title: string
    /** The dock's mark at mark-lg (32px). */
    mark?: ReactNode
    name: ReactNode
    meta?: ReactNode
    items: DockMenuItem[]
}

const SheetRow = ({item, onClose}: {item: DockMenuItem; onClose: () => void}) => {
    const select = () => {
        onClose()
        item.onSelect()
    }
    const text = (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
                className={cn(
                    "text-label font-medium text-foreground",
                    !item.description && LIFT.label,
                )}
            >
                {item.label}
            </span>
            {item.description ? (
                <span className="text-meta text-muted-foreground">{item.description}</span>
            ) : null}
        </span>
    )
    const icon = item.sheetIcon ?? item.icon
    const tile = icon ? (
        <IconTile size={32} aria-hidden className="[&_svg]:size-[18px]">
            {icon}
        </IconTile>
    ) : null
    const row = cn(
        "box-border flex w-full items-center gap-3 rounded-md border-0 bg-transparent p-2 text-left font-[inherit]",
        item.description ? "min-h-14" : "min-h-8",
    )
    if (item.toggle) {
        // The row is the switch's label: a tap anywhere on it turns it on or off.
        return (
            <label className={cn(row, "cursor-pointer hover:bg-accent")}>
                {tile}
                {text}
                <Switch size="sm" checked={item.checked} onCheckedChange={select} />
            </label>
        )
    }
    return (
        <button
            type="button"
            aria-pressed={item.checked}
            onClick={select}
            className={cn(row, "cursor-pointer focus-ring hover:bg-accent")}
        >
            {tile}
            {text}
            {item.checked ? (
                <CheckIcon size={18} aria-hidden className="shrink-0 text-foreground" />
            ) : null}
        </button>
    )
}

/** A dock's ··· menu: a bottom sheet with the dock's header on a phone, else a dropdown. */
export const DockMoreMenu = ({
    open,
    onOpenChange,
    sheet,
    trigger,
    title,
    mark,
    name,
    meta,
    items,
}: DockMoreMenuProps) => {
    const t = useT(commonCatalog)
    const close = () => onOpenChange(false)

    if (!sheet) {
        return (
            <DropdownMenu open={open} onOpenChange={onOpenChange}>
                <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
                <DropdownMenuContent align="end" aria-label={title}>
                    {items.map((item, index) => {
                        const body = (
                            <>
                                {item.icon}
                                <span className="flex min-w-0 flex-col">
                                    <span>{item.label}</span>
                                    {item.description ? (
                                        <span className="text-meta text-muted-foreground">
                                            {item.description}
                                        </span>
                                    ) : null}
                                </span>
                            </>
                        )
                        return [
                            item.divider && index > 0 ? (
                                <DropdownMenuSeparator key={`${item.label}-line`} />
                            ) : null,
                            item.checked === undefined ? (
                                <DropdownMenuItem key={item.label} onSelect={item.onSelect}>
                                    {body}
                                </DropdownMenuItem>
                            ) : (
                                <DropdownMenuCheckboxItem
                                    key={item.label}
                                    checked={item.checked}
                                    onSelect={item.onSelect}
                                >
                                    {body}
                                </DropdownMenuCheckboxItem>
                            ),
                        ]
                    })}
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetTrigger asChild>{trigger}</SheetTrigger>
            <SheetContent
                side="bottom"
                data-testid="dock-sheet"
                className="max-h-[85svh] gap-0 rounded-t-xl bg-popover px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-2"
                aria-describedby={undefined}
            >
                <span
                    aria-hidden
                    className="mx-auto mb-2 h-1 w-9 shrink-0 rounded-xs bg-border-strong"
                />
                <SheetTitle className="sr-only">{title}</SheetTitle>
                <div className="mb-1 flex items-center gap-2.5 border-0 border-b border-solid border-border-muted pb-3 pl-2 pt-1">
                    {mark ? (
                        <span
                            aria-hidden
                            // A dock passes its header mark (24px): the sheet draws it at mark-lg.
                            className="flex size-8 shrink-0 items-center justify-center [&>[data-slot=icon-tile]]:size-8 [&>[data-slot=icon-tile]]:rounded-md [&>[data-slot=icon-tile]_svg]:size-4"
                        >
                            {mark}
                        </span>
                    ) : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn("truncate text-title text-foreground", LIFT.title)}>
                            {name}
                        </span>
                        {meta ? (
                            <span className="truncate text-meta text-muted-foreground">{meta}</span>
                        ) : null}
                    </span>
                    <SheetClose asChild>
                        <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("common.close")}
                            className="relative size-8 after:absolute after:-inset-1.5 after:content-[''] [&_svg]:size-[18px]"
                        >
                            <X />
                        </Button>
                    </SheetClose>
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
                    {items.map((item, index) => [
                        item.divider && index > 0 ? (
                            <div
                                key={`${item.label}-line`}
                                aria-hidden
                                className="my-1 h-px shrink-0 bg-border-muted"
                            />
                        ) : null,
                        <SheetRow key={item.label} item={item} onClose={close} />,
                    ])}
                </div>
            </SheetContent>
        </Sheet>
    )
}
