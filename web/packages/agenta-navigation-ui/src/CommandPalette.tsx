import {memo, useEffect, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import commandPaletteCatalog from "@agenta/i18n/catalogs/shell.commandPalette"
import {EmptyBlock, LoadingButton} from "@agenta/ui/composed"
import {
    CommandDialog,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandSeparator,
    SkeletonBlock,
} from "@agenta/ui/ui"
import {MagnifyingGlass, WarningCircle} from "@phosphor-icons/react"

/** One row: a place to go (`href`) or a thing to do (`onSelect`). */
export interface CommandPaletteEntry {
    key: string
    label: string
    icon?: ReactNode
    /** Right-aligned context: the agent a session belongs to, a keyboard shortcut. */
    hint?: ReactNode
    href?: string
    onSelect?: () => void
}

export interface CommandPaletteGroup {
    key: string
    heading: string
    entries: CommandPaletteEntry[]
}

export interface CommandPaletteProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    query: string
    onQueryChange: (query: string) => void
    /** Already matched against `query` by the host — the palette lists what it is given. */
    groups: CommandPaletteGroup[]
    /** Follows an entry's `href`; the host owns its router. */
    onNavigate: (href: string) => void
    /** A result set is still on its way, so an empty list is not "nothing matches" yet. */
    loading?: boolean
    /** The results did not load: one line with Retry, in place of the rows. */
    failed?: {text: string; onRetry: () => void; retrying: boolean}
    /** Names what did not match; the default says that nothing did. */
    noMatchText?: string
    /** Shown with no query and no rows. */
    emptyText?: string
    placeholder?: string
    /** ⌘K / Ctrl+K toggles it while mounted. */
    shortcut?: boolean
}

/**
 * The "search everything" palette over the shadcn Command. The host builds the groups (sessions,
 * agents, pages, …) and the matching — some sources are searched server-side, and cmdk's own
 * filter would re-filter those hits, so it is off. Picking a row closes the palette.
 */
const CommandPalette = ({
    open,
    onOpenChange,
    query,
    onQueryChange,
    groups,
    onNavigate,
    loading = false,
    failed,
    noMatchText,
    emptyText,
    placeholder,
    shortcut = false,
}: CommandPaletteProps) => {
    const t = useT(navigationCatalog, commandPaletteCatalog, commonCatalog)
    useEffect(() => {
        if (!shortcut) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return
            event.preventDefault()
            onOpenChange(!open)
        }
        document.addEventListener("keydown", onKey)
        return () => document.removeEventListener("keydown", onKey)
    }, [shortcut, open, onOpenChange])

    const shown = groups.filter((group) => group.entries.length > 0)

    const pick = (entry: CommandPaletteEntry) => {
        onOpenChange(false)
        entry.onSelect?.()
        if (entry.href) onNavigate(entry.href)
    }

    return (
        <CommandDialog
            open={open}
            onOpenChange={onOpenChange}
            title={t("navigation.items.search")}
            description={t("shell.commandPalette.description")}
            shouldFilter={false}
            // Opens at once: it is used many times an hour (MICRO-04). The width is the dialog's.
            instant
            // Hung from the top, so a shorter list does not move the field.
            className="mt-[min(18vh,10rem)] self-start"
        >
            <CommandInput
                value={query}
                onValueChange={onQueryChange}
                placeholder={placeholder ?? t("shell.commandPalette.placeholder")}
                loading={loading}
                autoFocus
            />
            <CommandList>
                {shown.length > 0 ? null : failed ? (
                    <div role="alert" className="flex items-center gap-2 p-1 pl-3 text-label">
                        <WarningCircle aria-hidden size={16} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{failed.text}</span>
                        <LoadingButton
                            variant="ghost"
                            size="sm"
                            loading={failed.retrying}
                            onClick={failed.onRetry}
                        >
                            {t("shell.commandPalette.retry")}
                        </LoadingButton>
                    </div>
                ) : loading ? (
                    <div
                        role="status"
                        aria-busy
                        aria-label={t("shell.commandPalette.searching")}
                        className="p-1"
                    >
                        {["w-40", "w-28", "w-48"].map((width) => (
                            <span key={width} className="flex h-8 items-center px-2">
                                <SkeletonBlock className={`h-3 ${width}`} />
                            </span>
                        ))}
                    </div>
                ) : query.trim() ? (
                    <EmptyBlock
                        icon={<MagnifyingGlass aria-hidden />}
                        title={noMatchText ?? t("shell.commandPalette.nothingMatches")}
                        description={t("shell.commandPalette.tryAnotherWord")}
                        action={{label: t("common.clearSearch"), onSelect: () => onQueryChange("")}}
                    />
                ) : (
                    <CommandEmpty>
                        {emptyText ?? t("shell.commandPalette.nothingMatches")}
                    </CommandEmpty>
                )}
                {shown.map((group, index) => (
                    <div key={group.key}>
                        {index > 0 ? <CommandSeparator /> : null}
                        <CommandGroup heading={group.heading}>
                            {group.entries.map((entry) => (
                                <CommandItem
                                    key={entry.key}
                                    // Keys, not labels: two sessions can share a name.
                                    value={`${group.key}:${entry.key}`}
                                    onSelect={() => pick(entry)}
                                >
                                    {entry.icon ? (
                                        <span className="flex shrink-0 items-center">
                                            {entry.icon}
                                        </span>
                                    ) : null}
                                    <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                                    {entry.hint ? (
                                        // Capped, or on a phone the agent name ate the session's title.
                                        <span className="ml-auto max-w-[40%] shrink-0 truncate text-meta text-muted-foreground">
                                            {entry.hint}
                                        </span>
                                    ) : null}
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    </div>
                ))}
            </CommandList>
        </CommandDialog>
    )
}

export default memo(CommandPalette)
