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
import {Check} from "@phosphor-icons/react"

import {matchLabel, type PaletteItem, type PaletteSection} from "../assets/palette"

export interface PalettePanelProps {
    listId: string
    label: string
    query: string
    sections: PaletteSection[]
    activeIndex: number
    optionId: (index: number) => string
    onHover: (index: number) => void
    onSelect: (item: PaletteItem) => void
    /** The footer's word for Enter. */
    pickVerb: string
    loading?: boolean
    emptyText?: ReactNode
    /** The next step under the no-match title. */
    emptyHint?: ReactNode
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
    pickVerb,
    loading,
    emptyText,
    emptyHint,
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
            {top ? (
                <>
                    {top}
                    <div className="-mx-1 my-1 h-px shrink-0 bg-border-muted" />
                </>
            ) : null}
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
                {isEmpty && loading ? (
                    <ShimmerRows />
                ) : isEmpty ? (
                    <div className="flex flex-col gap-0.5 px-2 pb-2.5 pt-2">
                        <div className="text-label font-medium text-foreground">
                            {emptyText ?? t("ui.chatInput.noMatchFor", {query})}
                        </div>
                        {emptyHint ? (
                            <div className="text-meta text-muted-foreground">{emptyHint}</div>
                        ) : null}
                    </div>
                ) : (
                    sections.map((section, sectionIndex) => [
                        section.title ? (
                            <div
                                key={`${section.key}-title`}
                                role="presentation"
                                className={cn(
                                    // Sticky over the rows (and the glide) while the list scrolls.
                                    "sticky top-0 z-1 flex shrink-0 items-center bg-popover px-2 text-meta text-muted-foreground",
                                    touch ? "h-6" : "h-7",
                                    touch && sectionIndex > 0 && "mt-2",
                                )}
                            >
                                {section.title}
                            </div>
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
                        <span className="flex items-center gap-1">
                            <Kbd>{t("ui.chatInput.escKey")}</Kbd>
                            {t("ui.chatInput.close")}
                        </span>
                    </div>
                </>
            ) : null}
        </div>
    )
}

// Uneven widths so the placeholder reads as a list of names, not a progress bar.
const SHIMMER_WIDTHS = ["w-1/2", "w-1/3", "w-3/5"]

function ShimmerRows({rows = 3}: {rows?: number}) {
    return (
        <>
            {SHIMMER_WIDTHS.slice(0, rows).map((width) => (
                <div key={width} className="flex min-h-9 shrink-0 items-center gap-2.5 px-2">
                    <span className="size-6 shrink-0 animate-pulse rounded-md bg-secondary" />
                    <span className={cn("h-2.5 animate-pulse rounded bg-secondary", width)} />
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
}: {
    item: PaletteItem
    id: string
    active: boolean
    query: string
    onHover: () => void
    onSelect: () => void
}) {
    const t = useT(uiChatInputCatalog)
    const parts = matchLabel(item.label, query)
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
            className="ag-menu-row relative flex min-h-9 w-full shrink-0 cursor-pointer select-none items-center gap-2.5 rounded-sm px-2 py-1.5 text-label"
        >
            {item.mark ??
                (item.icon ? (
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground [&_svg]:size-3.5">
                        {item.icon}
                    </span>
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
                        title={item.detail ?? item.description}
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
        </div>
    )
}
