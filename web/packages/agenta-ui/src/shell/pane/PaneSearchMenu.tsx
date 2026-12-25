import {useState, type ReactElement, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {WarningCircleIcon} from "@phosphor-icons/react"

import {LoadingButton} from "../../composed/controls/loading-button"
import {PART} from "../../composed/layout/part-metrics"
import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {
    Command,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandSeparator,
} from "../../primitives/command"
import {MenuSheet} from "../../primitives/menu-sheet"
import {Popover, PopoverContent, PopoverTrigger} from "../../primitives/popover"
import {SkeletonBlock} from "../../primitives/skeleton"

import {useIsPanePhone} from "./layoutContext"

export interface SearchMenuRow {
    key: string
    label: string
    /** More text the search reads (a description). */
    keywords?: string
    mark?: ReactNode
    checked?: boolean
    onSelect: () => void
}

export interface SearchMenuGroup {
    key: string
    label?: string
    rows: readonly SearchMenuRow[]
}

export type SearchMenuList =
    | {kind: "loading"}
    | {kind: "ready"; groups: readonly SearchMenuGroup[]}
    | {kind: "error"; text: string; onRetry: () => void; retrying: boolean}

export interface PaneSearchListProps {
    /** Names the menu, and the sheet on a phone. */
    title: string
    placeholder: string
    list: SearchMenuList
    /** A heading that stays while the list loads, fails or is empty. */
    heading?: string
    /** Shown when there is nothing to search yet. */
    emptyText?: string
    noMatchText?: (query: string) => string
    /** A second line under it ("Try another name."), in the place of Clear search. */
    noMatchHint?: string
    /** The last row, under a line; it stays while the search hides the others ("Create new secret"). */
    lastAction?: {label: string; icon: ReactNode; onSelect: () => void}
}

export interface PaneSearchMenuProps extends PaneSearchListProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The button. It takes a ref. */
    trigger: ReactElement
    /** The popover is as wide as the button, as the menu of a select is. */
    matchTrigger?: boolean
}

/** The search and its rows, for a popover that is already open (a "+" menu). */
export function PaneSearchList({
    title,
    placeholder,
    list,
    heading,
    emptyText,
    noMatchText,
    noMatchHint,
    lastAction,
    onPicked,
}: PaneSearchListProps & {
    /** Runs before the picked row, to close the popover. */
    onPicked: () => void
}) {
    const t = useT(paneCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const [query, setQuery] = useState("")
    const pick = (action: () => void) => {
        onPicked()
        action()
    }

    const needle = query.trim().toLowerCase()
    const groups =
        list.kind !== "ready"
            ? []
            : !needle
              ? list.groups
              : list.groups.map((group) => ({
                    ...group,
                    rows: group.rows.filter((row) =>
                        `${row.label} ${row.keywords ?? ""}`.toLowerCase().includes(needle),
                    ),
                }))
    const shown = groups.filter((group) => group.rows.length > 0)

    return (
        <Command shouldFilter={false} label={title} className="h-auto">
            <CommandInput
                value={query}
                onValueChange={setQuery}
                placeholder={placeholder}
                // A phone's keyboard would cover the list it opens.
                autoFocus={!phone}
            />
            <CommandList className={phone ? "max-h-[60svh]" : undefined}>
                {heading ? (
                    <p className="m-0 px-3 pt-2.5 pb-1 text-meta font-medium text-muted-foreground">
                        {heading}
                    </p>
                ) : null}
                {list.kind === "loading" ? (
                    <div role="status" aria-busy aria-label={title} className="p-1">
                        {["w-28", "w-36", "w-24"].map((width) => (
                            <span
                                key={width}
                                className={cn("flex h-8 items-center gap-2 px-2", PART.touch)}
                            >
                                <SkeletonBlock shape="mark" className="size-4 shrink-0" />
                                <SkeletonBlock className={`h-3 ${width}`} />
                            </span>
                        ))}
                    </div>
                ) : list.kind === "error" ? (
                    // As high as three rows, like the other states.
                    <div role="alert" className="min-h-24 p-1 text-label">
                        <div className={cn("flex min-h-8 items-center gap-2 pl-2", PART.touch)}>
                            <WarningCircleIcon
                                aria-hidden
                                className="size-4 shrink-0 text-destructive"
                            />
                            <span className="min-w-0 flex-1">{list.text}</span>
                            <LoadingButton
                                variant="ghost"
                                size="sm"
                                loading={list.retrying}
                                onClick={list.onRetry}
                            >
                                {t("common.retry")}
                            </LoadingButton>
                        </div>
                    </div>
                ) : shown.length === 0 ? (
                    <div
                        role="status"
                        className="flex min-h-24 flex-col items-center justify-center gap-2 px-3 py-2 text-center text-label"
                    >
                        <span className="max-w-full min-w-0 break-words">
                            {!needle && emptyText
                                ? emptyText
                                : (noMatchText?.(query.trim()) ??
                                  t("ui.pane.noMatch", {query: query.trim()}))}
                        </span>
                        {needle && noMatchHint ? (
                            <span className="text-muted-foreground">{noMatchHint}</span>
                        ) : needle ? (
                            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                                {t("common.clearSearch")}
                            </Button>
                        ) : null}
                    </div>
                ) : (
                    shown.map((group) => (
                        <CommandGroup key={group.key} heading={group.label}>
                            {group.rows.map((row) => (
                                <CommandItem
                                    key={row.key}
                                    value={`${group.key}:${row.key}`}
                                    data-checked={row.checked || undefined}
                                    onSelect={() => pick(row.onSelect)}
                                >
                                    {row.mark}
                                    <span className="min-w-0 truncate">{row.label}</span>
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    ))
                )}
                {lastAction ? (
                    <>
                        <CommandSeparator alwaysRender />
                        <CommandGroup>
                            <CommandItem
                                value="last-action"
                                onSelect={() => pick(lastAction.onSelect)}
                            >
                                {lastAction.icon}
                                <span className="min-w-0 truncate">{lastAction.label}</span>
                            </CommandItem>
                        </CommandGroup>
                    </>
                ) : null}
            </CommandList>
        </Command>
    )
}

/** A search over grouped rows, from a button: a popover, or a sheet on a phone. */
export function PaneSearchMenu({
    open,
    onOpenChange,
    trigger,
    matchTrigger = false,
    ...list
}: PaneSearchMenuProps) {
    const phone = useIsPanePhone()
    const body = <PaneSearchList {...list} onPicked={() => onOpenChange(false)} />

    if (phone)
        return (
            <>
                <span className="contents" onClick={() => onOpenChange(true)}>
                    {trigger}
                </span>
                <MenuSheet open={open} onOpenChange={onOpenChange} title={list.title}>
                    <div data-part-size="phone">{body}</div>
                </MenuSheet>
            </>
        )
    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent
                collisionPadding={8}
                aria-label={list.title}
                className={matchTrigger ? "w-(--radix-popover-trigger-width)" : "w-popover-md"}
            >
                {body}
            </PopoverContent>
        </Popover>
    )
}
