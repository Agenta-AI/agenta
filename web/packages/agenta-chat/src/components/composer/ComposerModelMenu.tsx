import {useMemo, useRef, type RefObject} from "react"

import {PalettePanel, type PaletteItem, type PaletteSection} from "@agenta/editor/palette"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {
    getProviderIcon,
    type ProviderGroup,
    type ProviderOption,
} from "@agenta/ui/select-llm-provider"
import {CaretDown, MagnifyingGlass, Plus} from "@phosphor-icons/react"

import {ComposerPopover} from "./ComposerPopover"
import {useListMenu} from "./useListMenu"

/** The model a composer talks to and the models it may switch to. */
export interface ComposerModel {
    groups: ProviderGroup[]
    /** The current row's key, when the host resolved one; else `value` matches a row's value. */
    selectedKey?: string | null
    /** The current model id. */
    value: string | null
    onPick: (value: string, option: ProviderOption) => void
    /** "Add a model provider" under the list. */
    onAddProvider?: () => void
}

const rowKey = (option: ProviderOption) => option.key ?? option.value

/** The model button left of Send and its menu: search, one group per provider, Add a model provider. */
export function ComposerModelMenu({
    model,
    open,
    onOpenChange,
    anchorRef,
    compact,
    touch,
    disabled,
}: {
    model: ComposerModel
    open: boolean
    onOpenChange: (open: boolean) => void
    anchorRef: RefObject<HTMLElement | null>
    compact: boolean
    touch: boolean
    disabled?: boolean
}) {
    const t = useT(chatChatComposerCatalog)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const searchRef = useRef<HTMLInputElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const {groups, selectedKey, value, onPick, onAddProvider} = model

    const {sections, byKey, current} = useMemo(() => {
        const isCurrent = (option: ProviderOption) =>
            selectedKey ? rowKey(option) === selectedKey : option.value === value
        const byKey = new Map<string, ProviderOption>()
        let current: {label: string; iconKey: string} | null = null
        const sections: PaletteSection[] = groups.map((group, index) => {
            const iconKey = group.iconKey || group.label || ""
            const Logo = getProviderIcon(iconKey)
            return {
                key: group.key ?? group.label ?? String(index),
                title: group.label ?? "",
                items: group.options.map((option) => {
                    byKey.set(rowKey(option), option)
                    const here = isCurrent(option)
                    if (here) current = {label: option.label, iconKey}
                    // The catalog's tagline first; else a second line only when it says more than the group title.
                    const caption =
                        option.tagline ??
                        option.description ??
                        option.hint ??
                        option.searchCaption ??
                        option.caption
                    return {
                        key: rowKey(option),
                        label: option.label,
                        description: caption && caption !== group.label ? caption : undefined,
                        detail: option.description,
                        icon: Logo ? <Logo className="size-3.5" /> : null,
                        current: here,
                        kind: "action" as const,
                    }
                }),
            }
        })
        return {sections, byKey, current: current as {label: string; iconKey: string} | null}
    }, [groups, selectedKey, value])

    const pick = (item: PaletteItem) => {
        const option = byKey.get(item.key)
        if (option) onPick(option.value, option)
        onOpenChange(false)
    }
    const list = useListMenu({sections, open, onPick: pick})
    const label = current?.label ?? value ?? ""
    const ButtonLogo = current ? getProviderIcon(current.iconKey) : null

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                disabled={disabled}
                onClick={() => onOpenChange(!open)}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-label={t("chat.chatComposer.modelButton", {model: label})}
                data-state={open ? "open" : "closed"}
                className="inline-flex h-7 min-w-0 max-w-55 shrink cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent pl-2 pr-1.5 text-label font-medium text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
                {ButtonLogo ? (
                    <ButtonLogo aria-hidden className="size-3.5 shrink-0 text-foreground" />
                ) : null}
                <span className="min-w-0 truncate">{label}</span>
                <CaretDown aria-hidden className="ag-caret size-3 shrink-0" />
            </button>
            <ComposerPopover
                open={open}
                onOpenChange={onOpenChange}
                anchorRef={anchorRef}
                triggerRef={triggerRef}
                compact={compact}
                title={t("chat.chatComposer.models")}
                // A touch keyboard would cover the list: the list takes focus, not the search.
                focusList={() => (touch ? listRef.current : searchRef.current)?.focus()}
            >
                <PalettePanel
                    bare
                    touch={touch}
                    hints={false}
                    sheet={compact}
                    listId={list.listId}
                    label={t("chat.chatComposer.models")}
                    query={list.query}
                    sections={list.visible}
                    activeIndex={list.activeIndex}
                    optionId={list.optionId}
                    onHover={list.setActiveIndex}
                    onSelect={pick}
                    pickVerb={t("chat.chatComposer.verbSwitch")}
                    emptyText={t("chat.chatComposer.noModel", {query: list.query})}
                    listRef={listRef}
                    onListKeyDown={list.onKeyDown}
                    top={
                        // The icon sits in a row tile's 24px box, so search text lines up with the names.
                        <label className="flex h-9 shrink-0 items-center gap-2.5 px-2 text-muted-foreground">
                            <span className="flex size-6 shrink-0 items-center justify-center">
                                <MagnifyingGlass className="size-4" aria-hidden />
                            </span>
                            <input
                                ref={searchRef}
                                value={list.query}
                                onChange={(event) => list.setQuery(event.target.value)}
                                onKeyDown={list.onKeyDown}
                                placeholder={t("chat.chatComposer.searchModels")}
                                role="combobox"
                                aria-expanded
                                aria-controls={list.listId}
                                aria-activedescendant={
                                    list.visible.some((section) => section.items.length > 0)
                                        ? list.optionId(list.activeIndex)
                                        : undefined
                                }
                                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-label text-foreground outline-none placeholder:text-muted-foreground"
                            />
                        </label>
                    }
                    bottom={
                        onAddProvider ? (
                            <button
                                type="button"
                                onClick={() => {
                                    onOpenChange(false)
                                    onAddProvider()
                                }}
                                className="ag-menu-row flex min-h-9 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-sm border-0 bg-transparent px-2 py-1.5 text-left text-label font-medium text-foreground hover:bg-accent focus-ring"
                            >
                                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground">
                                    <Plus size={14} aria-hidden />
                                </span>
                                {t("chat.chatComposer.addProvider")}
                            </button>
                        ) : null
                    }
                />
            </ComposerPopover>
        </>
    )
}
