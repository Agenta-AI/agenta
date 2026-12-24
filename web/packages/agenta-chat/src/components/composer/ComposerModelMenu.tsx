import {useMemo, useRef, type RefObject} from "react"

import {PalettePanel, type PaletteItem, type PaletteSection} from "@agenta/editor/palette"
import {richText, useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {
    getProviderIcon,
    type ProviderGroup,
    type ProviderOption,
} from "@agenta/ui/select-llm-provider"
import {Kbd} from "@agenta/ui/ui"
import {CaretDown, Plus} from "@phosphor-icons/react"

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

/** The model button and its menu: typing filters, groups labelled only with two or more providers. */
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
                    // A model with no tagline is one line with a bare logo; rows never change height.
                    return {
                        key: rowKey(option),
                        label: option.label,
                        // The harness tag tells apart one model offered by two harnesses.
                        meta: [option.hint, option.tag].filter(Boolean).join(" · ") || undefined,
                        description: option.tagline || undefined,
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
    const list = useListMenu({sections, open, onPick: pick, typeToFilter: true})
    // Group labels only while two or more groups are shown (a filter can leave one).
    const shown = list.visible.filter((section) => section.items.length > 0)
    const visible = shown.length > 1 ? shown : shown.map((section) => ({...section, title: ""}))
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
                focusList={() => listRef.current?.focus()}
                // Esc clears a filter first, then closes.
                onEscapeKeyDown={(event) => {
                    if (!list.query) return
                    event.preventDefault()
                    list.setQuery("")
                }}
            >
                <PalettePanel
                    bare
                    touch={touch}
                    hints={false}
                    sheet={compact}
                    listId={list.listId}
                    label={t("chat.chatComposer.models")}
                    query={list.query}
                    sections={visible}
                    activeIndex={list.activeIndex}
                    optionId={list.optionId}
                    onHover={list.setActiveIndex}
                    onSelect={pick}
                    pickVerb={t("chat.chatComposer.verbSwitch")}
                    emptyText={t("chat.chatComposer.noModel", {query: list.query})}
                    listRef={listRef}
                    onListKeyDown={list.onKeyDown}
                    // As the board: hovering moves the fill, leaving glides it back to the chosen model.
                    onListLeave={touch ? undefined : list.returnToCurrent}
                    top={
                        list.query && shown.length > 0 ? (
                            // 28px, only while there is text: what filters, and how to clear it.
                            <div className="flex h-7 shrink-0 items-center justify-between gap-2 px-2 text-meta text-muted-foreground">
                                <span className="min-w-0 truncate">
                                    {richText(
                                        t("chat.chatComposer.filtering", {query: list.query}),
                                        {
                                            query: (text) => (
                                                <b className="font-medium text-foreground">
                                                    {text}
                                                </b>
                                            ),
                                        },
                                    )}
                                </span>
                                {touch ? null : (
                                    <span className="flex shrink-0 items-center gap-1">
                                        <Kbd>{t("chat.chatComposer.escKey")}</Kbd>
                                        {t("chat.chatComposer.clearFilter")}
                                    </span>
                                )}
                            </div>
                        ) : undefined
                    }
                    bottom={
                        onAddProvider ? (
                            <button
                                type="button"
                                onClick={() => {
                                    onOpenChange(false)
                                    onAddProvider()
                                }}
                                // An action under the list, not a choice: one muted line, a bare icon.
                                className="flex min-h-8 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-sm border-0 bg-transparent px-2 py-1 text-left text-label font-normal text-muted-foreground hover:bg-accent hover:text-foreground focus-ring"
                            >
                                <span className="mx-1 flex size-4 shrink-0 items-center justify-center">
                                    <Plus size={16} aria-hidden />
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
