import {useState, type ReactElement, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"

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
import {Spinner} from "../../primitives/spinner"

import {useIsPanePhone} from "./layoutContext"

export interface SearchMenuRow {
    key: string
    label: string
    /** More text the search reads (a description). */
    keywords?: string
    mark?: ReactNode
    /** A quiet word at the row's end. */
    meta?: string
    checked?: boolean
    busy?: boolean
    disabledReason?: string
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
    | {kind: "error"; text: string; retryLabel: string; onRetry: () => void}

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
    /** Given: the caller filters (a server search) and gets each query. Absent: the rows filter here. */
    onQueryChange?: (query: string) => void
    /** The last row, under a line; it stays while the search hides the others ("Create new secret"). */
    lastAction?: {label: string; icon: ReactNode; onSelect: () => void}
}

export interface PaneSearchMenuProps extends PaneSearchListProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The button. It takes a ref. */
    trigger: ReactElement
}

/** The search and its rows, for a popover that is already open (a "+" menu). */
export function PaneSearchList({
    title,
    placeholder,
    list,
    heading,
    emptyText,
    noMatchText,
    onQueryChange,
    lastAction,
    onPicked,
}: PaneSearchListProps & {
    /** Runs before the picked row, to close the popover. */
    onPicked: () => void
}) {
    const t = useT(paneCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const [query, setQuery] = useState("")
    const change = (next: string) => {
        setQuery(next)
        onQueryChange?.(next)
    }
    const pick = (action: () => void) => {
        onPicked()
        action()
    }

    const needle = query.trim().toLowerCase()
    const groups =
        list.kind !== "ready"
            ? []
            : onQueryChange || !needle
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
                onValueChange={change}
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
                            <span key={width} className="flex h-8 items-center gap-2 px-2">
                                <SkeletonBlock shape="mark" className="size-4 shrink-0" />
                                <SkeletonBlock className={`h-3 ${width}`} />
                            </span>
                        ))}
                    </div>
                ) : list.kind === "error" ? (
                    <CommandGroup>
                        <p role="alert" className="m-0 px-2 py-1.5 text-label text-destructive">
                            {list.text}
                        </p>
                        <CommandItem value="retry" onSelect={list.onRetry}>
                            {list.retryLabel}
                        </CommandItem>
                    </CommandGroup>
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
                        {needle ? (
                            <Button variant="secondary" size="sm" onClick={() => change("")}>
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
                                    disabled={Boolean(row.disabledReason) || row.busy}
                                    data-checked={row.checked || undefined}
                                    onSelect={() => pick(row.onSelect)}
                                >
                                    {row.mark}
                                    <span className="min-w-0 truncate">{row.label}</span>
                                    {row.busy ? <Spinner size="small" /> : null}
                                    {row.disabledReason || row.meta ? (
                                        <span className="ml-auto min-w-0 truncate text-meta text-muted-foreground">
                                            {row.disabledReason ?? row.meta}
                                        </span>
                                    ) : null}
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
export function PaneSearchMenu({open, onOpenChange, trigger, ...list}: PaneSearchMenuProps) {
    const phone = useIsPanePhone()
    const setOpen = (next: boolean) => {
        if (!next) list.onQueryChange?.("")
        onOpenChange(next)
    }
    const body = <PaneSearchList {...list} onPicked={() => setOpen(false)} />

    if (phone)
        return (
            <>
                <span className="contents" onClick={() => setOpen(true)}>
                    {trigger}
                </span>
                <MenuSheet open={open} onOpenChange={setOpen} title={list.title}>
                    {body}
                </MenuSheet>
            </>
        )
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent collisionPadding={8} aria-label={list.title} className="w-popover-md">
                {body}
            </PopoverContent>
        </Popover>
    )
}
