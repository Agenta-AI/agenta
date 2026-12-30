import * as React from "react"

import {CaretRightIcon, CheckIcon} from "@phosphor-icons/react"
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu"

import {cn} from "../foundation/utils/cn"

import {useLiftScope} from "./lift-scope"
import {MenuGlide} from "./menu-glide"
import {MENU_ITEM, MENU_ITEM_INSET, MENU_SURFACE} from "./menu-item"
import {closeWithEscape, isTouchSheet, SheetDrag} from "./use-sheet-drag"

/**
 * DropdownMenu — the shadcn dropdown menu on Radix, styled through the token bridge.
 * antd Dropdown mapping: getPopupContainer→container, danger→variant="destructive", divider→Separator.
 */

// The menu unfolds from its trigger (MICRO-02, `ag-overlay-motion` in surfaces.css). Its class
// outranks the global scroll-fade animation, whose missing `animationend` kept a closed menu
// mounted; the timeline reset keeps the menu's own animation on the document clock.
const MENU_MOTION = "ag-overlay-motion [animation-timeline:auto]"

/** Holds the pick that waits for the open menu to close. */
const AfterCloseContext = React.createContext<React.RefObject<(() => void) | null> | null>(null)

function DropdownMenu(props: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
    const afterClose = React.useRef<(() => void) | null>(null)
    return (
        <AfterCloseContext.Provider value={afterClose}>
            <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />
        </AfterCloseContext.Provider>
    )
}

function DropdownMenuPortal(props: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
    return <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
}

function DropdownMenuTrigger(props: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
    return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

function DropdownMenuGroup(props: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
    return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuRadioGroup(
    props: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>,
) {
    return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuSub(props: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
    return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuContent({
    className,
    sideOffset = 4,
    container,
    onCloseAutoFocus,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
    /** Portal target. Defaults to document.body; pass an element to render inline. */
    container?: HTMLElement | null
}) {
    const lift = useLiftScope()
    const afterClose = React.useContext(AfterCloseContext)
    return (
        <DropdownMenuPrimitive.Portal container={container}>
            <DropdownMenuPrimitive.Content
                data-slot="dropdown-menu-content"
                {...lift}
                sideOffset={sideOffset}
                className={cn(
                    // font-portal: portalled to <body>, outside the app font scope; box-border: preflight off.
                    "relative z-50 min-w-32 max-h-96 overflow-y-auto overflow-x-hidden p-1",
                    MENU_SURFACE,
                    MENU_MOTION,
                    className,
                )}
                onCloseAutoFocus={(event) => {
                    const run = afterClose?.current
                    if (!afterClose || !run) return onCloseAutoFocus?.(event)
                    afterClose.current = null
                    event.preventDefault()
                    run()
                }}
                {...props}
            >
                <MenuGlide />
                <SheetDrag onClose={closeWithEscape} when={isTouchSheet} />
                {children}
            </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
    )
}

const itemBase = [MENU_ITEM, `data-[inset]:${MENU_ITEM_INSET}`]

function DropdownMenuItem({
    className,
    inset,
    variant = "default",
    takesFocus = false,
    onSelect,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
    inset?: boolean
    variant?: "default" | "destructive"
    /** It moves the focus (to a name field), so it runs once the menu has closed. */
    takesFocus?: boolean
}) {
    const afterClose = React.useContext(AfterCloseContext)
    return (
        <DropdownMenuPrimitive.Item
            data-slot="dropdown-menu-item"
            data-inset={inset ? "" : undefined}
            data-variant={variant}
            className={cn(
                itemBase,
                // Error text on a 10% error tint when highlighted.
                variant === "destructive" &&
                    "text-destructive [&[data-highlighted]]:bg-destructive/10 [&[data-highlighted]]:text-destructive [&_svg]:text-destructive",
                className,
            )}
            onSelect={(event) => {
                if (takesFocus && afterClose) afterClose.current = () => onSelect?.(event)
                else onSelect?.(event)
            }}
            {...props}
        />
    )
}

function DropdownMenuCheckboxItem({
    className,
    children,
    checked,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
    return (
        <DropdownMenuPrimitive.CheckboxItem
            data-slot="dropdown-menu-checkbox-item"
            className={cn(itemBase, MENU_ITEM_INSET, className)}
            checked={checked}
            {...props}
        >
            <span className="pointer-events-none absolute left-2 flex size-4 items-center justify-center">
                <DropdownMenuPrimitive.ItemIndicator>
                    <CheckIcon className="size-3.5" />
                </DropdownMenuPrimitive.ItemIndicator>
            </span>
            {children}
        </DropdownMenuPrimitive.CheckboxItem>
    )
}

function DropdownMenuRadioItem({
    className,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
    return (
        <DropdownMenuPrimitive.RadioItem
            data-slot="dropdown-menu-radio-item"
            className={cn(itemBase, className)}
            {...props}
        >
            <span className="min-w-0 flex-1">{children}</span>
            {/* One pick: a check on the right, as Select marks it; the slot keeps labels still. */}
            <span className="pointer-events-none flex size-4 shrink-0 items-center justify-center">
                <DropdownMenuPrimitive.ItemIndicator>
                    <CheckIcon className="size-3.5" />
                </DropdownMenuPrimitive.ItemIndicator>
            </span>
        </DropdownMenuPrimitive.RadioItem>
    )
}

function DropdownMenuLabel({
    className,
    inset,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {inset?: boolean}) {
    return (
        <DropdownMenuPrimitive.Label
            data-slot="dropdown-menu-label"
            data-inset={inset ? "" : undefined}
            className={cn(
                "px-1.5 py-1 text-meta font-medium text-muted-foreground data-[inset]:pl-7",
                className,
            )}
            {...props}
        />
    )
}

function DropdownMenuSeparator({
    className,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
    // Full-bleed hairline (-mx-1 undoes the panel's p-1).
    return (
        <DropdownMenuPrimitive.Separator
            data-slot="dropdown-menu-separator"
            className={cn("-mx-1 my-1 h-px bg-border", className)}
            {...props}
        />
    )
}

function DropdownMenuShortcut({className, ...props}: React.ComponentProps<"span">) {
    return (
        <span
            data-slot="dropdown-menu-shortcut"
            className={cn(
                "ml-auto text-caption tracking-widest text-muted-foreground group-[[data-highlighted]]/dropdown-menu-item:text-accent-foreground",
                className,
            )}
            {...props}
        />
    )
}

function DropdownMenuSubTrigger({
    className,
    inset,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {inset?: boolean}) {
    return (
        <DropdownMenuPrimitive.SubTrigger
            data-slot="dropdown-menu-sub-trigger"
            data-inset={inset ? "" : undefined}
            className={cn(
                itemBase,
                "data-[state=open]:bg-accent data-[state=open]:text-accent-foreground",
                className,
            )}
            {...props}
        >
            {children}
            <CaretRightIcon className="ml-auto size-4" />
        </DropdownMenuPrimitive.SubTrigger>
    )
}

function DropdownMenuSubContent({
    className,
    container,
    children,
    ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent> & {
    /** Portal target. Defaults to document.body; pass an element to render inline. */
    container?: HTMLElement | null
}) {
    const lift = useLiftScope()
    return (
        <DropdownMenuPrimitive.Portal container={container}>
            <DropdownMenuPrimitive.SubContent
                data-slot="dropdown-menu-sub-content"
                {...lift}
                className={cn(
                    // Same panel as DropdownMenuContent.
                    "relative z-50 min-w-32 max-h-96 overflow-y-auto overflow-x-hidden p-1",
                    MENU_SURFACE,
                    MENU_MOTION,
                    className,
                )}
                {...props}
            >
                <MenuGlide />
                <SheetDrag onClose={closeWithEscape} when={isTouchSheet} />
                {children}
            </DropdownMenuPrimitive.SubContent>
        </DropdownMenuPrimitive.Portal>
    )
}

export {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuCheckboxItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuGroup,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
    DropdownMenuPortal,
}
