/**
 * The models an agent can run, as one inline list by connection. A group's head names the
 * connection; a connection that several harnesses drive names each one over its models. A row
 * shows the readable name only, and the search also matches the raw id.
 */
import {createElement, useLayoutEffect, useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import uiLlmProviderCatalog from "@agenta/i18n/catalogs/ui.llmProvider"
import {CheckIcon, MagnifyingGlassIcon} from "@phosphor-icons/react"

import {SearchInput} from "../../composed/controls/input-affix"
import {Banner} from "../../composed/feedback/banner"
import {EmptyBlock} from "../../composed/feedback/empty-block"
import {IconTile} from "../../composed/layout/icon-tile"
import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {GlideList} from "../../primitives/menu-glide"
import {MENU_ITEM} from "../../primitives/menu-item"
import {SkeletonBlock} from "../../primitives/skeleton"

import type {ProviderGroup, ProviderOption, ProviderSection} from "./types"
import {getProviderIcon, optionMatchesSearch} from "./utils"

export type ModelPickerState =
    | {kind: "loading"}
    | {kind: "error"; onRetry: () => void}
    | {kind: "ready"; groups: ProviderGroup[]}

export interface ModelPickerListProps {
    state: ModelPickerState
    /** The picked option's key; selects one row when several groups offer the same id. */
    selectedKey?: string | null
    value?: string | null
    onChange: (value: string, option: ProviderOption) => void
    disabled?: boolean
    /** One warning line under the models: why the picked one cannot run. */
    notice?: string
}

const sectionsOf = (group: ProviderGroup): ProviderSection[] =>
    group.sections ?? (group.options.length ? [{key: "", label: "", options: group.options}] : [])

/** The groups with only the options that match; a group with none drops out. */
const filterGroups = (groups: ProviderGroup[], term: string): ProviderGroup[] =>
    term
        ? groups.flatMap((group) => {
              const sections = sectionsOf(group)
                  .map((section) => ({
                      ...section,
                      options: section.options.filter((option) =>
                          optionMatchesSearch(option, group, term),
                      ),
                  }))
                  .filter((section) => section.options.length > 0)
              return sections.length ? [{...group, sections}] : []
          })
        : groups

/**
 * Where the list opens: the head of the current model's group at the top, so the person sees whose
 * model it is. A group taller than the list centres the current model instead.
 */
const scrollToCurrent = (list: HTMLElement) => {
    const row = list.querySelector<HTMLElement>("li button[aria-pressed=true]")
    const group = row?.closest<HTMLElement>("section")
    if (!row || !group) return
    const listTop = list.getBoundingClientRect().top - list.scrollTop
    const groupTop = group.getBoundingClientRect().top - listTop
    const rowRect = row.getBoundingClientRect()
    const rowTop = rowRect.top - listTop
    const rowBottom = rowTop + rowRect.height
    list.scrollTop =
        rowBottom - groupTop <= list.clientHeight
            ? groupTop
            : rowTop - (list.clientHeight - rowRect.height) / 2
}

const ModelPickerList = ({
    state,
    selectedKey,
    value,
    onChange,
    disabled = false,
    notice,
}: ModelPickerListProps) => {
    const t = useT(uiLlmProviderCatalog, commonCatalog)
    const [search, setSearch] = useState("")
    const term = search.trim().toLowerCase()
    const all = state.kind === "ready" ? state.groups : null
    const groups = useMemo(() => filterGroups(all ?? [], term), [all, term])
    // Only providers to connect: there is nothing to search.
    const searchable = !all || all.some((group) => group.options.length > 0)

    // Once, when the models are there; a later pick or search keeps the person's own scroll.
    const listRef = useRef<HTMLDivElement | null>(null)
    const ready = state.kind === "ready"
    useLayoutEffect(() => {
        if (ready && listRef.current) scrollToCurrent(listRef.current)
    }, [ready])

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {searchable ? (
                <div className="shrink-0 px-4 pt-3 pb-4">
                    <SearchInput
                        placeholder={t("ui.llmProvider.searchModels")}
                        aria-label={t("ui.llmProvider.searchModels")}
                        value={search}
                        allowClear
                        disabled={disabled}
                        onValueChange={setSearch}
                    />
                </div>
            ) : null}
            <GlideList
                ref={listRef}
                data-testid="model-picker-list"
                className={cn(
                    "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4",
                    searchable ? "pt-2.5" : "pt-3",
                )}
            >
                {state.kind === "loading" ? (
                    <ModelPickerSkeleton label={t("ui.llmProvider.loadingModels")} />
                ) : state.kind === "error" ? (
                    <Banner
                        tone="warning"
                        actions={[{label: t("common.retry"), onSelect: state.onRetry}]}
                    >
                        {t("ui.llmProvider.couldNotLoadModels")}
                    </Banner>
                ) : (
                    groups.map((group) => (
                        <ModelGroup
                            key={group.key ?? group.label}
                            group={group}
                            disabled={disabled}
                            isPicked={(option) =>
                                selectedKey
                                    ? (option.key ?? option.value) === selectedKey
                                    : option.value === value
                            }
                            onPick={(option) => onChange(option.value, option)}
                        />
                    ))
                )}
                {state.kind === "ready" && groups.length === 0 ? (
                    <EmptyBlock
                        icon={<MagnifyingGlassIcon aria-hidden />}
                        title={t("ui.llmProvider.noModelsMatch", {query: search.trim()})}
                    />
                ) : null}
                {notice && state.kind === "ready" ? (
                    <p className="m-0 px-2.5 text-meta text-warning">{notice}</p>
                ) : null}
            </GlideList>
        </div>
    )
}

/** The line over the models of a connection, or of one harness: its text is on the rows' line. */
const HEAD =
    "flex min-h-5 min-w-0 items-center gap-1.5 px-2.5 text-meta font-normal text-muted-foreground"

const ModelGroup = ({
    group,
    disabled,
    isPicked,
    onPick,
}: {
    group: ProviderGroup
    disabled: boolean
    isPicked: (option: ProviderOption) => boolean
    onPick: (option: ProviderOption) => void
}) => {
    const sections = sectionsOf(group)
    const dimmed = (disabled || group.disabled) && "opacity-50"
    return (
        <section className="flex flex-col gap-2">
            <div className={HEAD}>
                <span className={cn("truncate", dimmed)}>{group.label}</span>
                {group.tag ? <span className={cn("shrink-0", dimmed)}>{group.tag}</span> : null}
                {group.action ? (
                    <Button
                        variant="outline"
                        size="xs"
                        className="-my-0.5 ml-auto"
                        onClick={group.action.onSelect}
                    >
                        {group.action.label}
                    </Button>
                ) : null}
            </div>
            {sections.length ? (
                <div className="flex flex-col gap-1.5">
                    {sections.map((section) => (
                        <div key={section.key} className="flex flex-col gap-1.5">
                            {sections.length > 1 && section.label ? (
                                <div className={cn(HEAD, dimmed)}>{section.label}</div>
                            ) : null}
                            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                                {section.options.map((option) => (
                                    <li key={option.key ?? option.value}>
                                        <ModelRow
                                            option={option}
                                            iconKey={
                                                providerOf(option) ?? group.iconKey ?? group.label
                                            }
                                            picked={isPicked(option)}
                                            disabled={disabled || Boolean(group.disabled)}
                                            onPick={() => onPick(option)}
                                        />
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>
            ) : null}
        </section>
    )
}

const providerOf = ({metadata}: ProviderOption) =>
    typeof metadata?.provider === "string" ? metadata.provider : undefined

const ModelRow = ({
    option,
    iconKey,
    picked,
    disabled,
    onPick,
}: {
    option: ProviderOption
    iconKey: string | null | undefined
    picked: boolean
    disabled: boolean
    onPick: () => void
}) => {
    const icon = getProviderIcon(iconKey ?? "")
    return (
        <button
            type="button"
            // Plain buttons, not a listbox: the view stack keeps Escape (back).
            aria-pressed={picked}
            data-selected-row={picked || undefined}
            disabled={disabled}
            onClick={onPick}
            className={cn(
                MENU_ITEM,
                "focus-ring-inset border-0 bg-transparent px-2.5 text-left font-[inherit] text-body-sm text-foreground disabled:cursor-not-allowed disabled:opacity-50",
            )}
        >
            {icon ? <IconTile>{createElement(icon, {className: "size-3.5"})}</IconTile> : null}
            <span className="min-w-0 truncate">{option.label}</span>
            {option.hint ? (
                <span className="shrink-0 text-meta text-muted-foreground">{option.hint}</span>
            ) : null}
            {picked ? <CheckIcon aria-hidden className="ml-auto" /> : null}
        </button>
    )
}

/** The shape of two groups. */
const ModelPickerSkeleton = ({label}: {label: string}) => (
    <div role="status" aria-busy aria-label={label} className="flex flex-col gap-4">
        {[3, 2].map((rows, group) => (
            <div key={group} className="flex flex-col gap-2">
                <div className={HEAD}>
                    <SkeletonBlock className="h-3 w-20" />
                </div>
                <div className="flex flex-col gap-1.5">
                    {Array.from({length: rows}, (_, row) => (
                        <div
                            key={row}
                            className="flex h-8 items-center gap-2 px-2.5 in-data-[part-size=phone]:h-11"
                        >
                            <SkeletonBlock shape="mark" className="size-6" />
                            <SkeletonBlock className="h-3 w-36" />
                        </div>
                    ))}
                </div>
            </div>
        ))}
    </div>
)

export default ModelPickerList
