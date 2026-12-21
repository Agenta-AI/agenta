/** The list every composer menu draws (`/`, `@`, agents, models); presentation only. */
import {
    useEffect,
    useLayoutEffect,
    useRef,
    type KeyboardEvent,
    type ReactNode,
    type RefObject,
} from "react"

import {useT} from "@agenta/i18n"
import uiChatInputCatalog from "@agenta/i18n/catalogs/ui.chatInput"
import {useScrollEdges} from "@agenta/ui/hooks"
import {cn, Kbd, MENU_SURFACE, MenuGlide} from "@agenta/ui/ui"
import {CaretRight, Check, MagnifyingGlass} from "@phosphor-icons/react"

import {flattenSections, matchLabel, type PaletteItem, type PaletteSection} from "../assets/palette"

export interface PalettePanelProps {
    listId: string
    label: string
    query: string
    sections: PaletteSection[]
    activeIndex: number
    optionId: (index: number) => string
    onHover: (index: number) => void
    onSelect: (item: PaletteItem) => void
    /** Opens a row that has an `openQuery` (→, or the row's open button). */
    onOpen?: (item: PaletteItem) => void
    /** The footer's word for Enter. */
    pickVerb: string
    loading?: boolean
    emptyText?: ReactNode
    /** The group label above the no-match and loading rows (Files, Commands and skills). */
    emptyLabel?: string
    /** The footer's word for Esc: "close", or "back" on a second level. */
    escVerb?: string
    /** Touch: 4px between rows, about 4½ rows before the list scrolls. */
    touch?: boolean
    /** The ↑↓ ↵ esc footer. Off on touch, on a compact window and in the model menu. */
    hints?: boolean
    /** A compact window: the inline list pads 6px. */
    compact?: boolean
    /** Drawn inside a sheet, which is its own surface and lets the list grow to 420px. */
    sheet?: boolean
    /** Drawn inside another surface (a popover or a sheet). */
    bare?: boolean
    /** A row above the list (the model filter line). */
    top?: ReactNode
    /** A row under the list after a divider (Add a model provider). */
    bottom?: ReactNode
    /** The list takes keyboard focus itself (opened from a button rather than typed in the field). */
    listRef?: RefObject<HTMLDivElement | null>
    onListKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
    /** The pointer left the list (the model menu returns the fill to the chosen model). */
    onListLeave?: () => void
    className?: string
}

export function PalettePanel({
    listId,
    label,
    query,
    sections,
    activeIndex,
    optionId,
    onHover,
    onSelect,
    onOpen,
    pickVerb,
    loading,
    emptyText,
    emptyLabel,
    escVerb,
    touch,
    hints = !touch,
    compact,
    sheet,
    bare,
    top,
    bottom,
    listRef,
    onListKeyDown,
    onListLeave,
    className,
}: PalettePanelProps) {
    const t = useT(uiChatInputCatalog)
    let rowIndex = -1
    const isEmpty = sections.every((section) => section.items.length === 0)
    const focusable = !!onListKeyDown
    const ownListRef = useRef<HTMLDivElement | null>(null)
    const edges = useScrollEdges(ownListRef, [sections, loading])
    const fade =
        edges.top && edges.bottom ? "both" : edges.top ? "top" : edges.bottom ? "bottom" : undefined
    const titled = sections.some((section) => section.title && section.items.length > 0)
    const opensActive = !!onOpen && !!flattenSections(sections)[activeIndex]?.openQuery

    // A new search starts at the top; the old offset could scroll a short result out of sight.
    useLayoutEffect(() => {
        if (ownListRef.current) ownListRef.current.scrollTop = 0
    }, [query])

    // The highlight can move past the scrolled edge with the arrow keys.
    useEffect(() => {
        document.getElementById(optionId(activeIndex))?.scrollIntoView?.({block: "nearest"})
    }, [activeIndex, optionId])

    return (
        <div
            data-slot="palette"
            className={cn(
                "flex min-h-0 flex-col",
                compact && !bare ? "p-1.5" : "p-1",
                !bare && MENU_SURFACE,
                className,
            )}
        >
            {/* As the board: the header or filter line sits on the list, no divider. */}
            {top}
            <div
                ref={(el) => {
                    ownListRef.current = el
                    if (listRef) listRef.current = el
                }}
                id={listId}
                data-fade={fade}
                role="listbox"
                aria-label={label}
                tabIndex={focusable ? 0 : undefined}
                aria-activedescendant={focusable && !isEmpty ? optionId(activeIndex) : undefined}
                onKeyDown={onListKeyDown}
                onPointerLeave={onListLeave}
                className={cn(
                    "ag-list-fade relative flex min-h-0 flex-col overflow-y-auto outline-none",
                    // The sticky label's height: the top fade and the scroll padding start under it.
                    !titled ? "[--ag-fade-label:0px]" : touch ? "[--ag-fade-label:24px]" : null,
                    sheet ? "max-h-105 gap-1" : touch ? "max-h-62 gap-1" : "max-h-74 gap-0.5",
                )}
            >
                <MenuGlide />
                {isEmpty && emptyLabel ? <GroupLabel touch={touch}>{emptyLabel}</GroupLabel> : null}
                {isEmpty && loading ? (
                    <ShimmerRows />
                ) : isEmpty ? (
                    // The menu keeps its shape: one muted row in the row position, not an error.
                    <div className="flex min-h-9 shrink-0 items-center gap-2.5 px-2 py-1.5 text-label text-muted-foreground">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary">
                            <MagnifyingGlass size={14} aria-hidden />
                        </span>
                        {emptyText ?? t("ui.chatInput.noMatchFor", {query})}
                    </div>
                ) : (
                    sections.map((section, sectionIndex) => [
                        section.title ? (
                            <GroupLabel
                                key={`${section.key}-title`}
                                touch={touch}
                                spaced={touch && sectionIndex > 0}
                            >
                                {section.title}
                            </GroupLabel>
                        ) : null,
                        ...section.items.map((item) => {
                            rowIndex += 1
                            const index = rowIndex
                            return (
                                <PaletteRow
                                    key={item.key}
                                    item={item}
                                    id={optionId(index)}
                                    active={index === activeIndex}
                                    query={query}
                                    onHover={() => onHover(index)}
                                    onSelect={() => onSelect(item)}
                                    onOpen={
                                        onOpen && item.openQuery ? () => onOpen(item) : undefined
                                    }
                                    touch={touch}
                                />
                            )
                        }),
                    ])
                )}
                {!isEmpty && loading ? <ShimmerRows rows={2} /> : null}
            </div>
            {bottom ? (
                <>
                    <div className="-mx-1 my-1 h-px shrink-0 bg-border-muted" />
                    {bottom}
                </>
            ) : null}
            {/* No rows, no keys to explain. */}
            {hints && !isEmpty ? (
                <>
                    <div className="-mx-1 my-1 h-px shrink-0 bg-border-muted" />
                    <div className="flex h-7 shrink-0 items-center gap-3 px-2 text-meta text-muted-foreground">
                        <span className="flex items-center gap-1">
                            <Kbd>↑</Kbd>
                            <Kbd>↓</Kbd>
                            {t("ui.chatInput.move")}
                        </span>
                        <span className="flex items-center gap-1">
                            <Kbd>↵</Kbd>
                            {pickVerb}
                        </span>
                        {opensActive ? (
                            <span className="flex items-center gap-1">
                                <Kbd>→</Kbd>
                                {t("ui.chatInput.open")}
                            </span>
                        ) : null}
                        <span className="flex items-center gap-1">
                            <Kbd>{t("ui.chatInput.escKey")}</Kbd>
                            {escVerb ?? t("ui.chatInput.close")}
                        </span>
                    </div>
                </>
            ) : null}
        </div>
    )
}

/** A group label: sticky over the rows (and the glide) while the list scrolls. */
function GroupLabel({
    touch,
    spaced,
    children,
}: {
    touch?: boolean
    spaced?: boolean
    children: ReactNode
}) {
    return (
        <div
            role="presentation"
            className={cn(
                "sticky top-0 z-1 flex shrink-0 items-center bg-popover px-2 text-meta text-muted-foreground",
                touch ? "h-6" : "h-7",
                spaced && "mt-2",
            )}
        >
            {children}
        </div>
    )
}

// Uneven widths so the placeholder reads as a list of names and lines, not a progress bar.
const SHIMMER_WIDTHS = [
    ["w-2/5", "w-3/5"],
    ["w-3/10", "w-1/2"],
    ["w-2/5", "w-1/2"],
]

/** A row's shape while it loads: the tile and two bars, pulsing in opacity (MOTION-02). */
function ShimmerRows({rows = 3}: {rows?: number}) {
    return (
        <>
            {SHIMMER_WIDTHS.slice(0, rows).map(([name, line]) => (
                <div
                    key={name + line}
                    className="ag-pulse flex min-h-9 shrink-0 items-center gap-2.5 px-2 py-1.5"
                >
                    <span className="size-6 shrink-0 rounded-md bg-secondary" />
                    <span className="flex flex-1 flex-col gap-1.5">
                        <span className={cn("h-2.5 rounded-sm bg-secondary", name)} />
                        <span className={cn("h-2 rounded-sm bg-secondary", line)} />
                    </span>
                </div>
            ))}
        </>
    )
}

function PaletteRow({
    item,
    id,
    active,
    query,
    onHover,
    onSelect,
    onOpen,
    touch,
}: {
    item: PaletteItem
    id: string
    active: boolean
    query: string
    onHover: () => void
    onSelect: () => void
    onOpen?: () => void
    touch?: boolean
}) {
    const t = useT(uiChatInputCatalog)
    const parts = matchLabel(item.label, query)
    // A row with no second line is one 32px line with a bare 16px icon (STATE-02).
    const oneLine = !item.description
    return (
        <div
            id={id}
            role="option"
            aria-selected={active}
            data-glide-active={active || undefined}
            // A move, not an enter: a row that opens under a still pointer must not take the highlight.
            onMouseMove={active ? undefined : onHover}
            // mousedown, not click: the field must not lose the caret before the pick runs.
            onMouseDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault()
                onSelect()
            }}
            className={cn(
                "ag-menu-row relative flex w-full shrink-0 cursor-pointer select-none items-center gap-2.5 rounded-sm px-2 text-label",
                oneLine ? "min-h-8 py-1" : "min-h-9 py-1.5",
            )}
        >
            {item.mark ??
                (item.icon ? (
                    oneLine ? (
                        <span className="mx-1 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                            {item.icon}
                        </span>
                    ) : (
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground [&_svg]:size-3.5">
                            {item.icon}
                        </span>
                    )
                ) : null)}
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-foreground">
                    {parts?.match ? (
                        <>
                            {parts.before}
                            <span className="underline decoration-foreground/40 underline-offset-[3px]">
                                {parts.match}
                            </span>
                            {parts.after}
                        </>
                    ) : (
                        item.label
                    )}
                    {item.meta ? (
                        <span className="ml-1.5 font-normal text-muted-foreground">
                            {item.meta}
                        </span>
                    ) : null}
                </span>
                {item.description ? (
                    <span
                        // Only a longer text gets a native tooltip; the line itself is not repeated.
                        title={item.detail}
                        className="truncate text-meta text-muted-foreground"
                    >
                        {item.description}
                    </span>
                ) : null}
            </span>
            {item.tail ? (
                <span className="shrink-0 whitespace-nowrap text-meta text-muted-foreground">
                    {item.tail}
                </span>
            ) : null}
            {item.current ? (
                <span className="flex shrink-0 items-center text-foreground">
                    <Check size={16} aria-hidden />
                    <span className="sr-only">{t("ui.chatInput.current")}</span>
                </span>
            ) : null}
            {onOpen ? (
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t("ui.chatInput.openItem", {name: item.label})}
                    // The row picks on mousedown; this button opens instead, and keeps the caret.
                    onMouseDown={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        if (event.button === 0) onOpen()
                    }}
                    className={cn(
                        "-mr-1 flex shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground transition-colors duration-fast hover:bg-secondary hover:text-foreground",
                        touch ? "size-8" : "size-6",
                    )}
                >
                    <CaretRight size={14} aria-hidden />
                </button>
            ) : null}
        </div>
    )
}
