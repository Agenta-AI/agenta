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

import {GlideArea} from "./GlideArea"
import {useSidebarView} from "./view"

interface MenuContextValue {
    close: () => void
    /** The menu is a phone's bottom sheet. */
    sheet: boolean
}

/** The panel every menu beside a pointer stands on. */
export const MENU_CLASS = "ag-sb-menu overflow-hidden border border-solid border-border p-1"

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
    const at = items.indexOf(event.target as HTMLElement)
    const next = edge ?? (at < 0 ? (step === 1 ? 0 : -1) : (at + (step ?? 0)) % items.length)
    items.at(next)?.focus()
}

/** Gives the rows of a menu the way to close it, for a panel that is not a `SidebarMenu`. */
export const MenuHost = ({close, children}: {close: () => void; children: ReactNode}) => {
    const value = useMemo<MenuContextValue>(() => ({close, sheet: false}), [close])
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
    // A panel that replaces another takes the focus from the row that opened it.
    useEffect(() => {
        const panel = ref.current
        if (!panel || panel.contains(document.activeElement)) return
        const first = panel.querySelector<HTMLElement>(`input, ${ITEM}`)
        ;(first ?? panel).focus({preventScroll: true})
    }, [])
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
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The sheet's heading on a phone, and the menu's name for a screen reader. */
    title: string
    /** Beside the sheet's heading: a session's state. */
    titleNote?: ReactNode
    /** Takes the click. Or give `anchor`: the menu then only stands next to it. */
    trigger?: ReactElement
    anchor?: RefObject<{getBoundingClientRect: () => DOMRect} | null>
    side?: "top" | "right" | "bottom"
    align?: "start" | "end"
    alignOffset?: number
    className?: string
    /** Where the focus returns when no trigger takes it. */
    returnFocus?: RefObject<HTMLElement | null>
    children: ReactNode
}

/** Every menu of the sidebar: a 224px popover beside a pointer, a bottom sheet on a phone. */
export const SidebarMenu = ({
    open,
    onOpenChange,
    title,
    titleNote,
    trigger,
    anchor,
    side = "right",
    align = "start",
    alignOffset,
    className,
    returnFocus,
    children,
}: SidebarMenuProps) => {
    const sheet = useSidebarView().surface === "phone"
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
    const body = <MenuContext.Provider value={host}>{children}</MenuContext.Provider>

    if (sheet)
        return (
            <Sheet open={open} onOpenChange={onOpenChange}>
                {trigger ? <SheetTrigger asChild>{trigger}</SheetTrigger> : null}
                <SheetContent
                    side="bottom"
                    aria-describedby={undefined}
                    onCloseAutoFocus={onCloseAutoFocus}
                    className="ag-sb-sheet max-h-[70dvh] rounded-t-xl border-0 bg-popover"
                >
                    <span
                        aria-hidden
                        className="absolute left-1/2 top-2 h-1 w-8 -translate-x-1/2 rounded-round bg-border"
                    />
                    <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-6">
                        <SheetTitle className="m-0 min-w-0 truncate text-title">{title}</SheetTitle>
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
                side={side}
                align={align}
                alignOffset={alignOffset}
                collisionPadding={8}
                aria-label={title}
                onCloseAutoFocus={onCloseAutoFocus}
                className={cn(MENU_CLASS, "w-56", className)}
            >
                {body}
            </PopoverContent>
        </Popover>
    )
}
