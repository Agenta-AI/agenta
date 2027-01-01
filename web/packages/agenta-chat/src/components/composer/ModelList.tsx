import {useMemo, type RefObject} from "react"

import {
    PalettePanel,
    PHONE_ROW,
    PHONE_ROW_ICON,
    type PaletteItem,
    type PaletteSection,
} from "@agenta/editor/palette"
import {richText, useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {
    getProviderIcon,
    type ProviderGroup,
    type ProviderOption,
} from "@agenta/ui/select-llm-provider"
import {cn, LIFT} from "@agenta/ui/styles"
import {Kbd} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"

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

const isCurrent = (
    {selectedKey, value}: Pick<ComposerModel, "selectedKey" | "value">,
    option: ProviderOption,
) =>
    selectedKey ? rowKey(option) === selectedKey : option.value === value

/** The name and the logo of the current model, for the button and the + sheet's row. */
export const currentModel = (model: ComposerModel) => {
    for (const group of model.groups) {
        const option = group.options.find((entry) => isCurrent(model, entry))
        if (option)
            return {label: option.label, Logo: getProviderIcon(group.iconKey || group.label || "")}
    }
    return {label: model.value ?? "", Logo: null}
}

/** The model list's rows, filter and keys; typing filters. */
export function useModelList({
    model,
    open,
    onClose,
}: {
    model: ComposerModel
    open: boolean
    onClose: () => void
}) {
    const {groups, selectedKey, value, onPick} = model
    const {sections, byKey} = useMemo(() => {
        const byKey = new Map<string, ProviderOption>()
        const sections: PaletteSection[] = groups.map((group, index) => {
            const Logo = getProviderIcon(group.iconKey || group.label || "")
            return {
                key: group.key ?? group.label ?? String(index),
                title: group.label ?? "",
                items: group.options.map((option) => {
                    byKey.set(rowKey(option), option)
                    // A model with no tagline is one line with a bare logo; rows never change height.
                    return {
                        key: rowKey(option),
                        label: option.label,
                        // The harness tag tells apart one model offered by two harnesses.
                        meta: [option.hint, option.tag].filter(Boolean).join(" · ") || undefined,
                        description: option.tagline || undefined,
                        detail: option.description,
                        icon: Logo ? <Logo className="size-3.5" /> : null,
                        current: isCurrent({selectedKey, value}, option),
                        kind: "action" as const,
                    }
                }),
            }
        })
        return {sections, byKey}
    }, [groups, selectedKey, value])

    const pick = (item: PaletteItem) => {
        const option = byKey.get(item.key)
        if (option) onPick(option.value, option)
        onClose()
    }
    const list = useListMenu({sections, open, onPick: pick, typeToFilter: true})
    return {
        ...list,
        pick,
        /** Esc clears a filter first: true when it did. */
        clearFilter: () => {
            if (!list.query) return false
            list.setQuery("")
            return true
        },
    }
}

/** The models, groups labelled only with two or more providers, and "Add a model provider". */
export function ModelList({
    list,
    touch,
    sheet = false,
    escHint,
    listRef,
    onAddProvider,
}: {
    list: ReturnType<typeof useModelList>
    touch: boolean
    /** In the phone's + sheet. */
    sheet?: boolean
    /** Names Esc beside the filter; off on touch. */
    escHint: boolean
    listRef: RefObject<HTMLDivElement | null>
    /** Runs after the host closed the list. */
    onAddProvider?: () => void
}) {
    const t = useT(chatChatComposerCatalog)
    // Group labels only while two or more groups are shown (a filter can leave one).
    const shown = list.visible.filter((section) => section.items.length > 0)
    const visible = shown.length > 1 ? shown : shown.map((section) => ({...section, title: ""}))
    return (
        <PalettePanel
            bare
            touch={touch || sheet}
            hints={false}
            sheet={sheet}
            listId={list.listId}
            label={t("chat.chatComposer.models")}
            query={list.query}
            sections={visible}
            activeIndex={list.activeIndex}
            optionId={list.optionId}
            onHover={list.setActiveIndex}
            onSelect={list.pick}
            pickVerb={t("chat.chatComposer.verbSwitch")}
            emptyText={t("chat.chatComposer.noModel", {query: list.query})}
            listRef={listRef}
            onListKeyDown={list.onKeyDown}
            // As the board: hovering moves the fill, leaving glides it back to the chosen model.
            onListLeave={touch ? undefined : list.returnToCurrent}
            top={
                list.query && shown.length > 0 ? (
                    // 28px, only while there is text: what filters, and how to clear it.
                    <div className="flex h-7 shrink-0 items-center justify-between gap-2 px-2 text-meta text-muted-foreground in-data-[phone-scale]:px-3">
                        <span className={cn("min-w-0 truncate", LIFT.meta)}>
                            {richText(t("chat.chatComposer.filtering", {query: list.query}), {
                                query: (text) => (
                                    <b className="font-medium text-foreground">{text}</b>
                                ),
                            })}
                        </span>
                        {escHint ? (
                            <span className="flex shrink-0 items-center gap-1">
                                <Kbd>{t("chat.chatComposer.escKey")}</Kbd>
                                {t("chat.chatComposer.clearFilter")}
                            </span>
                        ) : null}
                    </div>
                ) : undefined
            }
            bottom={
                onAddProvider ? (
                    <button
                        type="button"
                        onClick={onAddProvider}
                        // An action under the list, not a choice: one muted line, a bare icon.
                        className={cn(
                            "flex min-h-8 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-sm border-0 bg-transparent px-2 py-1 text-left text-label font-normal text-muted-foreground hover:bg-accent hover:text-foreground focus-ring",
                            PHONE_ROW,
                            // As the board: its fill is 4px wider than a row's, its icon stays under theirs.
                            sheet && "-mx-1 w-[calc(100%+8px)]",
                        )}
                    >
                        <span
                            className={cn(
                                "mx-1 flex size-4 shrink-0 items-center justify-center [&_svg]:size-4",
                                PHONE_ROW_ICON,
                                "in-data-[phone-scale]:mx-1",
                            )}
                        >
                            <Plus aria-hidden />
                        </span>
                        <span className={LIFT.label}>{t("chat.chatComposer.addProvider")}</span>
                    </button>
                ) : null
            }
        />
    )
}
