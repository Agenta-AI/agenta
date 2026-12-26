import * as React from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {CheckIcon, CircleNotchIcon, MagnifyingGlassIcon, XIcon} from "@phosphor-icons/react"
import {Command as CommandPrimitive} from "cmdk"

import {cn} from "../foundation/utils/cn"

import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from "./dialog"
import {MenuGlide} from "./menu-glide"
import {MENU_ITEM} from "./menu-item"

/**
 * Command — shadcn's Nova command palette on `cmdk`, styled through the token bridge.
 *
 * A filtered list with keyboard navigation: `Command` > `CommandInput` + `CommandList` >
 * `CommandGroup` > `CommandItem`. `CommandDialog` wraps the same parts in a `Dialog` for a
 * ⌘K-style palette. Geometry follows Nova (a padded panel, a filled field, 8px rows in a
 * dialog); the highlight is `accent`, not Nova's `muted` — in dark, `--muted` equals the
 * panel's own background.
 */

function Command({className, ...props}: React.ComponentProps<typeof CommandPrimitive>) {
    return (
        <CommandPrimitive
            data-slot="command"
            className={cn(
                "flex size-full flex-col overflow-hidden rounded-xl bg-popover p-1 text-popover-foreground",
                className,
            )}
            {...props}
        />
    )
}

// 1ms, not `animation: none`: Radix still gets the animationend it waits for on close.
const INSTANT =
    "data-[state=open]:![animation-duration:1ms] data-[state=closed]:![animation-duration:1ms]"

function CommandDialog({
    title: titleProp,
    description: descriptionProp,
    children,
    className,
    showCloseButton = false,
    shouldFilter,
    instant = false,
    ...props
}: React.ComponentProps<typeof Dialog> & {
    /** Screen-reader name for the dialog. */
    title?: string
    /** Screen-reader description for the dialog. */
    description?: string
    className?: string
    showCloseButton?: boolean
    /** cmdk's own fuzzy filter; off when the host already matched (server search). */
    shouldFilter?: boolean
    /** Opens and closes at once, for a palette used many times an hour (MICRO-04). */
    instant?: boolean
}) {
    const t = useT(uiControlsCatalog)
    const title = titleProp ?? t("ui.controls.commandPalette")
    const description = descriptionProp ?? t("ui.controls.commandDescription")
    return (
        <Dialog {...props}>
            <DialogHeader className="sr-only">
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <DialogContent
                className={cn("overflow-hidden rounded-xl p-0", instant && INSTANT, className)}
                overlayClassName={instant ? INSTANT : undefined}
                showCloseButton={showCloseButton}
                // The search field takes focus on open, whatever else is focusable in the list.
                onOpenAutoFocus={(event) => {
                    const input = (
                        event.currentTarget as HTMLElement | null
                    )?.querySelector<HTMLElement>("[cmdk-input]")
                    if (!input) return
                    event.preventDefault()
                    input.focus()
                }}
            >
                <Command
                    shouldFilter={shouldFilter}
                    // The field is 16px from the dialog's edge.
                    className="[&_[data-slot=command-input-wrapper]]:px-3 [&_[data-slot=command-input-wrapper]]:pt-2"
                >
                    {children}
                </Command>
            </DialogContent>
        </Dialog>
    )
}

function CommandInput({
    className,
    loading = false,
    look = "field",
    value,
    onValueChange,
    ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
    /** A search runs: a spinner at the end. */
    loading?: boolean
    /** "field": a box in the panel's gutter. "line": the menu's first row, over a line. */
    look?: "field" | "line"
}) {
    const t = useT(uiControlsCatalog)
    const field = React.useRef<HTMLInputElement>(null)
    const line = look === "line"
    return (
        <div data-slot="command-input-wrapper" className={line ? undefined : "p-1 pb-0"}>
            <div
                className={cn(
                    "flex in-data-[part-size=phone]:h-11 items-center gap-2",
                    line
                        ? "h-9 border-0 border-b border-solid border-border-muted px-3"
                        : "h-8 rounded-control bg-popover px-2.5 ring-1 ring-inset ring-border transition-[box-shadow] focus-ring-field",
                )}
            >
                <MagnifyingGlassIcon
                    className={cn(
                        "size-4 shrink-0",
                        line ? "text-muted-foreground" : "text-foreground",
                    )}
                />
                <CommandPrimitive.Input
                    ref={field}
                    data-slot="command-input"
                    value={value}
                    onValueChange={onValueChange}
                    className={cn(
                        "box-border h-full w-full min-w-0 border-0 bg-transparent p-0 font-[inherit] text-body-sm text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
                        className,
                    )}
                    {...props}
                />
                {loading ? (
                    <CircleNotchIcon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                ) : null}
                {value && onValueChange ? (
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={t("ui.controls.clearInput")}
                        onClick={() => {
                            onValueChange("")
                            field.current?.focus()
                        }}
                        className="flex shrink-0 cursor-pointer items-center border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                    >
                        <XIcon className="size-3.5" />
                    </button>
                ) : null}
            </div>
        </div>
    )
}

function CommandList({
    className,
    children,
    onKeyDown,
    ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
    return (
        <CommandPrimitive.List
            data-slot="command-list"
            onKeyDown={(event) => {
                onKeyDown?.(event)
                // cmdk turns every Enter into a pick of the marked row, also on Retry in the list.
                if (event.key === "Enter" && (event.target as Element).closest("button, a"))
                    event.stopPropagation()
            }}
            className={cn(
                "max-h-72 scroll-py-1 overflow-y-auto overflow-x-hidden outline-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                className,
            )}
            {...props}
        >
            <MenuGlide />
            {children}
        </CommandPrimitive.List>
    )
}

function CommandEmpty({className, ...props}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
    return (
        <CommandPrimitive.Empty
            data-slot="command-empty"
            className={cn("py-6 text-center text-body", className)}
            {...props}
        />
    )
}

function CommandGroup({className, ...props}: React.ComponentProps<typeof CommandPrimitive.Group>) {
    return (
        <CommandPrimitive.Group
            data-slot="command-group"
            className={cn(
                "overflow-hidden p-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
                className,
            )}
            {...props}
        />
    )
}

function CommandSeparator({
    className,
    ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
    return (
        <CommandPrimitive.Separator
            data-slot="command-separator"
            className={cn("-mx-1 h-px bg-border", className)}
            {...props}
        />
    )
}

function CommandItem({
    className,
    children,
    ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
    return (
        <CommandPrimitive.Item
            data-slot="command-item"
            className={cn(
                MENU_ITEM,
                // cmdk marks rows with data-selected / data-disabled="true", not Radix's attributes.
                "group/command-item not-in-[.ag-glide-list]:data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground",
                "data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
                className,
            )}
            {...props}
        >
            {children}
            {/* A picked row's check, as in a combobox; hidden where a shortcut owns the slot. */}
            <CheckIcon className="ml-auto opacity-0 group-has-[[data-slot=command-shortcut]]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
        </CommandPrimitive.Item>
    )
}

function CommandShortcut({className, ...props}: React.ComponentProps<"span">) {
    return (
        <span
            data-slot="command-shortcut"
            className={cn(
                "ml-auto text-caption tracking-widest text-muted-foreground group-data-[selected=true]/command-item:text-accent-foreground",
                className,
            )}
            {...props}
        />
    )
}

export {
    Command,
    CommandDialog,
    CommandInput,
    CommandList,
    CommandEmpty,
    CommandGroup,
    CommandItem,
    CommandShortcut,
    CommandSeparator,
}
