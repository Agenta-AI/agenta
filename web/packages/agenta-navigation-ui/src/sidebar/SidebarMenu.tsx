import {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useRef,
    type KeyboardEvent,
    type ReactElement,
    type ReactNode,
    type RefObject,
} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    cn,
    Popover,
    PopoverAnchor,
    PopoverContent,
    PopoverTrigger,
    Sheet,
    SheetContent,
    SheetTitle,
    SheetTrigger,
} from "@agenta/ui/ui"
import {ArrowLeftIcon} from "@phosphor-icons/react"

import {GlideArea} from "./GlideArea"
import {SidebarIconButton} from "./SidebarIconButton"
import {useSidebarView} from "./view"

interface MenuContextValue {
    close: () => void
    /** The menu is a phone's bottom sheet. */
    sheet: boolean
    /** The panel opened on hover: it leaves the focus where it is. */
    hovered?: boolean
}

/** The panel every menu beside a pointer stands on. */
export const MENU_CLASS = "ag-sb-menu overflow-hidden border border-solid border-border p-1"

/** From an icon of the closed sidebar over its edge, 4px into the page. */
const RAIL_GAP = 12

const MenuContext = createContext<MenuContextValue>({close: () => {}, sheet: false})
export const useSidebarMenu = () => useContext(MenuContext)

const ITEM = "[data-menu-item]:not(:disabled):not([aria-disabled=true])"

/** Arrow keys, Home and End move over the items; a field keeps its own keys but Up and Down. */
const moveOnKey = (event: KeyboardEvent<HTMLElement>) => {
    const inField = event.target instanceof HTMLInputElement
    const step = {ArrowDown: 1, ArrowUp: -1}[event.key]
    const edge = inField ? undefined : {Home: 0, End: -1}[event.key]
    if (step === undefined && edge === undefined) return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEM)]
    if (!items.length) return
    event.preventDefault()
    const at = items.findIndex((item) => item === event.target)
    const next = edge ?? (at < 0 ? (step === 1 ? 0 : -1) : (at + (step ?? 0)) % items.length)
    items.at(next)?.focus()
}

/** The sheet's rows take the focus, not a search field: no phone keyboard opens. */
const focusPanel = (event: Event) => {
    if (!(event.currentTarget instanceof HTMLElement)) return
    event.preventDefault()
    event.currentTarget.querySelector<HTMLElement>("[role=menu]")?.focus({preventScroll: true})
}

/** Gives the rows of a menu the way to close it, for a panel that is not a `SidebarMenu`. */
export const MenuHost = ({
    close,
    hovered,
    children,
}: {
    close: () => void
    hovered?: boolean
    children: ReactNode
}) => {
    const value = useMemo<MenuContextValue>(
        () => ({close, sheet: false, hovered}),
        [close, hovered],
    )
    return <MenuContext.Provider value={value}>{children}</MenuContext.Provider>
}

/** The menu's rows, with one hover fill. The panel takes the keys. */
export const MenuPanel = ({
    children,
    className,
    label,
}: {
    children: ReactNode
    className?: string
    label?: string
}) => {
    const ref = useRef<HTMLDivElement>(null)
    const {sheet, hovered} = useSidebarMenu()
    // A panel that replaces another takes the focus from the row that opened it. In a sheet the
    // panel itself takes it, so that no phone keyboard opens.
    // So does one whose focused field left with a change of its rows.
    const placed = useRef(false)
    useEffect(() => {
        const panel = ref.current
        if (hovered || !panel) return
        const lost = !placed.current || document.activeElement === document.body
        placed.current = true
        if (!lost || panel.contains(document.activeElement)) return
        const first = sheet ? null : panel.querySelector<HTMLElement>(`input, ${ITEM}`)
        ;(first ?? panel).focus({preventScroll: true})
    })
    return (
        <div
            ref={ref}
            role="menu"
            aria-label={label}
            tabIndex={-1}
            onKeyDown={moveOnKey}
            className={cn("outline-none", className)}
        >
            <GlideArea className="ag-sb-list">{children}</GlideArea>
        </div>
    )
}

export interface SidebarMenuProps {
    /** The panel's id, for the `aria-controls` of a button that is no `trigger`. */
    id?: string
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The sheet's heading on a phone, and the menu's name for a screen reader. */
    title: string
    /** The panel replaced another: the sheet's heading takes the way back. */
    onBack?: () => void
    /** Beside the sheet's heading: a session's state. */
    titleNote?: ReactNode
    /** Takes the click. Or give `anchor`: the menu then only stands next to it. */
    trigger?: ReactElement
    anchor?: RefObject<{getBoundingClientRect: () => DOMRect} | null>
    side?: "top" | "right" | "bottom"
    align?: "start" | "end"
    alignOffset?: number
    sideOffset?: number
    /** As wide as the row that opens it, so it follows the sidebar's width. */
    matchTrigger?: boolean
    className?: string
    /** Where the focus returns when no trigger takes it. */
    returnFocus?: RefObject<HTMLElement | null>
    children: ReactNode
}

/** Every menu of the sidebar: a popover beside a pointer, 224px unless it matches its row, a bottom sheet on a phone. */
export const SidebarMenu = ({
    id,
    open,
    onOpenChange,
    title,
    onBack,
    titleNote,
    trigger,
    anchor,
    side = "right",
    align = "start",
    alignOffset,
    sideOffset,
    matchTrigger = false,
    className,
    returnFocus,
    children,
}: SidebarMenuProps) => {
    const t = useT(commonCatalog)
    const {surface, collapsed} = useSidebarView()
    const sheet = surface === "phone"
    const beside = collapsed && side === "right"
    const host = useMemo<MenuContextValue>(
        () => ({close: () => onOpenChange(false), sheet}),
        [onOpenChange, sheet],
    )
    const onCloseAutoFocus = returnFocus
        ? (event: Event) => {
              event.preventDefault()
              returnFocus.current?.focus({preventScroll: true})
          }
        : undefined
    // Radix names the panel itself for a trigger.
    const own = id ? {id} : undefined
    const body = <MenuContext.Provider value={host}>{children}</MenuContext.Provider>

    if (sheet)
        return (
            <Sheet open={open} onOpenChange={onOpenChange}>
                {trigger ? <SheetTrigger asChild>{trigger}</SheetTrigger> : null}
                <SheetContent
                    side="bottom"
                    {...own}
                    aria-describedby={undefined}
                    onOpenAutoFocus={focusPanel}
                    onCloseAutoFocus={onCloseAutoFocus}
                    overlayClassName="z-50"
                    className="ag-sb-sheet max-h-[70dvh] rounded-t-xl border-0 bg-popover"
                >
                    <span
                        aria-hidden
                        className="absolute left-1/2 top-2 h-1 w-8 -translate-x-1/2 rounded-round bg-border"
                    />
                    <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-6">
                        {onBack ? (
                            <SidebarIconButton
                                label={t("common.back")}
                                onClick={onBack}
                                className="-mr-1"
                            >
                                <ArrowLeftIcon />
                            </SidebarIconButton>
                        ) : null}
                        <SheetTitle className="min-w-0 truncate text-subtitle">{title}</SheetTitle>
                        {titleNote}
                    </div>
                    <div className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-[calc(8px+env(safe-area-inset-bottom))]">
                        {body}
                    </div>
                </SheetContent>
            </Sheet>
        )
    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            {trigger ? <PopoverTrigger asChild>{trigger}</PopoverTrigger> : null}
            {anchor ? <PopoverAnchor virtualRef={anchor} /> : null}
            <PopoverContent
                {...own}
                side={side}
                align={align}
                alignOffset={alignOffset}
                sideOffset={sideOffset ?? (beside ? RAIL_GAP : undefined)}
                collisionPadding={beside ? 18 : 8}
                aria-label={title}
                onCloseAutoFocus={onCloseAutoFocus}
                className={cn(
                    MENU_CLASS,
                    // Where neither side has room for all of it, the menu scrolls.
                    "max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain [scrollbar-width:none]",
                    matchTrigger ? "w-[var(--radix-popover-trigger-width)]" : "w-56",
                    className,
                )}
            >
                {body}
            </PopoverContent>
        </Popover>
    )
}
