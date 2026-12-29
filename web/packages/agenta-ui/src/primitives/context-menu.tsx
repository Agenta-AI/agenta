import * as React from "react"

import * as ContextMenuPrimitive from "@radix-ui/react-context-menu"

import {cn} from "../foundation/utils/cn"

import {MenuGlide} from "./menu-glide"
import {MENU_ITEM, MENU_SURFACE} from "./menu-item"

/**
 * ContextMenu — the right-click counterpart of DropdownMenu, on the Radix primitive. Chrome and
 * item geometry are copied token-for-token from dropdown-menu.tsx so a context menu and a click
 * menu over the same rows are indistinguishable.
 *
 * antd → @agenta/ui mapping:
 *   <Dropdown menu={{items}} trigger={["contextMenu"]}><node/></Dropdown>
 *     → <ContextMenu><ContextMenuTrigger asChild><node/></ContextMenuTrigger>
 *       <ContextMenuContent><ContextMenuItem/> · <ContextMenuSeparator/></ContextMenuContent>
 *       </ContextMenu>
 */

function ContextMenu(props: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
    return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger(props: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
    return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />
}

function ContextMenuContent({
    className,
    container,
    children,
    ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content> & {
    /** Portal target. Defaults to document.body; pass an element to render inline. */
    container?: HTMLElement | null
}) {
    return (
        <ContextMenuPrimitive.Portal container={container}>
            <ContextMenuPrimitive.Content
                data-slot="context-menu-content"
                className={cn(
                    // Chrome copied from DropdownMenuContent (antd `.ant-dropdown-menu`).
                    "relative z-50 max-h-96 overflow-y-auto overflow-x-hidden p-1",
                    MENU_SURFACE,
                    // Unfolds from the pointer (MICRO-02), with the same scroll-timeline reset as
                    // DropdownMenuContent.
                    "ag-overlay-motion [animation-timeline:auto]",
                    className,
                )}
                {...props}
            >
                <MenuGlide />
                {children}
            </ContextMenuPrimitive.Content>
        </ContextMenuPrimitive.Portal>
    )
}

const itemBase = MENU_ITEM

function ContextMenuItem({
    className,
    variant = "default",
    ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
    variant?: "default" | "destructive"
}) {
    return (
        <ContextMenuPrimitive.Item
            data-slot="context-menu-item"
            data-variant={variant}
            className={cn(
                itemBase,
                variant === "destructive" &&
                    "text-destructive [&[data-highlighted]]:bg-destructive/10 [&_svg]:text-destructive",
                className,
            )}
            {...props}
        />
    )
}

function ContextMenuSeparator({
    className,
    ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
    return (
        <ContextMenuPrimitive.Separator
            data-slot="context-menu-separator"
            className={cn("mx-1 my-1 h-px bg-border", className)}
            {...props}
        />
    )
}

export {ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator}
