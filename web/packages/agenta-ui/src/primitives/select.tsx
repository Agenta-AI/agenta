import * as React from "react"

import {CaretDownIcon, CaretUpDown, CaretUpIcon, CheckIcon} from "@phosphor-icons/react"
import * as SelectPrimitive from "@radix-ui/react-select"
import {cva, type VariantProps} from "class-variance-authority"

import {cn} from "../foundation/utils/cn"

import {useLiftScope} from "./lift-scope"
import {MenuGlide} from "./menu-glide"
import {MENU_ITEM, MENU_SURFACE} from "./menu-item"
import {dialogWithFocus} from "./use-opener-focus"
import {closeWithEscape, isTouchSheet, SheetDrag} from "./use-sheet-drag"

/**
 * Select — a Radix + cva primitive in @agenta/ui, following shadcn's source conventions (no
 * `forwardRef`, `data-slot` on every part). Re-skinned to antd's geometry via the shared control scale, so the
 * trigger is dimensionally identical to Input (antd gives both h28/px11/r8/12px).
 *
 * SCOPE: single-select only, which is all this codebase uses — there is no `mode="multiple"`
 * or `mode="tags"` anywhere in @agenta/ui. Radix Select is single-select by design; if a
 * multi-select is ever needed it is a Combobox (searchable select), not a prop on this.
 *
 * Searchable selects (antd `showSearch`) are also a Combobox, not this component.
 *
 * antd → @agenta/ui mapping:
 *   <Select options={[{value,label}]} value onChange />
 *     → <Select value onValueChange><SelectTrigger><SelectValue/></SelectTrigger>
 *       <SelectContent><SelectItem value=…>label</SelectItem></SelectContent></Select>
 *   size small/middle/large → sm/default/lg · variant borderless → ghost
 *   allowClear → no equivalent (add an explicit "none" item, or use a Combobox)
 */

const selectTriggerVariants = cva(
    [
        // CONTROL_RESET — see button.tsx (preflight is off app-wide for antd's sake).
        "box-border border-solid font-[inherit]",
        // text-left: preflight is off, so the UA's `button { text-align: center }` would centre
        // the selected label on the button-based triggers (Select, and every consumer of this variant).
        "flex w-full items-center justify-between gap-1 border text-left text-foreground outline-none",
        // Border, fill and text change on the theme timing (MOTION-01).
        "transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out)]",
        // Radix's Value span doesn't take a className, so shrink and truncate it from here — without
        // this a long selected label wraps or overflows the trigger and pushes the chevron out. Scoped to the value
        // slot: a bare `[&>span]` also stretched the trailing adornment span (Combobox/Cascader wrap
        // their chevron + clear in one), floating the chevron mid-trigger instead of at its edge.
        "[&>[data-slot=select-value]]:min-w-0 [&>[data-slot=select-value]]:flex-1 [&>[data-slot=select-value]]:truncate",
        "cursor-pointer disabled:cursor-not-allowed disabled:opacity-50",
        // antd greys only the placeholder TEXT; the root keeps the foreground colour.
        "[&[data-placeholder]_[data-slot=select-value]]:text-muted-foreground",
        // antd's error state colours the border AND the text/arrow/placeholder; no glow (FORM-02).
        "aria-[invalid=true]:border-destructive aria-[invalid=true]:data-[state=open]:border-destructive aria-[invalid=true]:text-destructive",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
    ],
    {
        variants: {
            variant: {
                // Focus glow (the neutral ring) on: Radix Select button (focus / data-open)
                // AND the Combobox div-trigger (has a focused input inside).
                default:
                    "bg-background border-border focus-ring-field data-[state=open]:border-foreground disabled:bg-border/50 in-data-[part-size=phone]:text-field-lg",
                filled: "bg-muted border-transparent hover:bg-accent focus:bg-background focus-ring-field data-[state=open]:border-foreground in-data-[part-size=phone]:text-field-lg",
                // Transparent, not `border-0`: antd keeps a 1px transparent border so the
                // content box stays identical to the outlined variant.
                ghost: "bg-transparent border-transparent",
            },
            size: {
                // antd's small Select keeps the default height and type ramp and only
                // tightens padding — unlike its small Input (h24/10px). Measured, not assumed.
                sm: "h-control px-input-sm text-field-md rounded-control-sm",
                default: "h-control px-input text-field-md rounded-control",
                lg: "h-control-lg px-input-lg text-field-lg rounded-control-lg",
                // The canvas select: an up-down icon.
                compact: "h-control px-2.5 text-field-md rounded-control",
            },
        },
        defaultVariants: {variant: "default", size: "default"},
    },
)

function Select(props: React.ComponentProps<typeof SelectPrimitive.Root>) {
    return <SelectPrimitive.Root data-slot="select" {...props} />
}

function SelectGroup(props: React.ComponentProps<typeof SelectPrimitive.Group>) {
    return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

function SelectValue(props: React.ComponentProps<typeof SelectPrimitive.Value>) {
    return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

export interface SelectTriggerProps
    extends
        Omit<React.ComponentProps<typeof SelectPrimitive.Trigger>, "size">,
        VariantProps<typeof selectTriggerVariants> {
    /** The trailing icon in place of the chevron (the canvas up-down icon, for one). One element:
     *  Radix renders it through `asChild`. */
    icon?: React.ReactElement | null
}

function SelectTrigger({className, variant, size, icon, children, ...props}: SelectTriggerProps) {
    const defaultIcon =
        size === "compact" ? (
            <CaretUpDown aria-hidden size={14} className="text-muted-foreground" />
        ) : (
            // Beside a borderless value the caret is part of the text.
            <CaretDownIcon
                className={cn(
                    "ag-caret",
                    variant === "ghost" ? "size-3" : "size-3.5 text-muted-foreground",
                )}
            />
        )
    return (
        <SelectPrimitive.Trigger
            data-slot="select-trigger"
            className={cn(selectTriggerVariants({variant, size}), className)}
            {...props}
        >
            {children}
            <SelectPrimitive.Icon asChild>{icon ?? defaultIcon}</SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
    )
}

function SelectContent({
    className,
    children,
    position = "popper",
    container,
    onCloseAutoFocus,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.Content> & {
    /** Portal target. Defaults to document.body; pass an element to render inline. */
    container?: HTMLElement | null
}) {
    const lift = useLiftScope()
    return (
        <SelectPrimitive.Portal container={container}>
            <SelectPrimitive.Content
                data-slot="select-content"
                {...lift}
                position={position}
                className={cn(
                    // font-portal: this content portals to <body>, escaping the app font scope.
                    // antd `.ant-select-dropdown` is borderless with the overlay shadow (boxShadowSecondary)
                    // and borderRadiusLG (10px) — NOT a bordered shadcn panel.
                    // box-border: preflight is off, so width must include the p-1 padding
                    // (else the panel renders 8px wider than the trigger / antd dropdown).
                    "relative z-50 max-h-96 min-w-[8rem] overflow-hidden p-1",
                    MENU_SURFACE,
                    // The same open and close as a popover and a menu (surfaces.css).
                    "ag-overlay-motion",
                    // Pin the panel to the trigger width (antd matches dropdown to trigger). With
                    // box-border the border-box equals the trigger width; the p-1 padding stays inside.
                    position === "popper" &&
                        "w-[var(--radix-select-trigger-width)] data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1",
                    className,
                )}
                {...props}
                // The field gets the focus back, unless the picked row opened a dialog.
                onCloseAutoFocus={(event) => {
                    onCloseAutoFocus?.(event)
                    if (dialogWithFocus()) event.preventDefault()
                }}
            >
                <SheetDrag onClose={closeWithEscape} when={isTouchSheet} slidesOut />
                <SelectScrollUpButton />
                <SelectPrimitive.Viewport
                    className={cn(
                        // w-full fills the padded inner box; the panel width is pinned on Content,
                        // so DON'T re-force min-w to the trigger width here (that re-adds the padding).
                        position === "popper" && "h-[var(--radix-select-trigger-height)] w-full",
                    )}
                >
                    <MenuGlide />
                    {children}
                </SelectPrimitive.Viewport>
                <SelectScrollDownButton />
            </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
    )
}

function SelectLabel({className, ...props}: React.ComponentProps<typeof SelectPrimitive.Label>) {
    return (
        <SelectPrimitive.Label
            data-slot="select-label"
            className={cn(
                "px-input-sm py-input-y-sm text-field-sm text-muted-foreground",
                className,
            )}
            {...props}
        />
    )
}

function SelectItem({
    className,
    children,
    description,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & {
    /** A second line under the name. The trigger never shows it. */
    description?: string
}) {
    const descriptionId = React.useId()
    return (
        <SelectPrimitive.Item
            data-slot="select-item"
            aria-describedby={description ? descriptionId : undefined}
            className={cn(
                MENU_ITEM,
                "justify-between",
                description && "min-h-14 gap-3 py-2 leading-4.5",
                // Radix's ItemText span doesn't take a className, so shrink it from here —
                // without this a long option overflows the panel instead of truncating.
                "[&>span]:min-w-0 [&>span]:flex-1",
                className,
            )}
            {...props}
        >
            {description ? (
                <span className="flex flex-col">
                    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
                    <span
                        id={descriptionId}
                        className="whitespace-normal text-label font-normal leading-4.5 text-muted-foreground"
                    >
                        {description}
                    </span>
                </span>
            ) : (
                <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
            )}
            {/* DELIBERATE deviation from antd v6 (documented): antd v6 dropped the default
                selected-check (the .ant-select-item-option-state span is empty, width 0) that v5
                had. We keep the check as an explicit affordance — sits where antd reserves the
                state slot (right side), colorPrimary. See Select.md §Deliberate deviations. */}
            <SelectPrimitive.ItemIndicator asChild>
                <CheckIcon className={cn("size-4 shrink-0 text-foreground")} />
            </SelectPrimitive.ItemIndicator>
        </SelectPrimitive.Item>
    )
}

function SelectSeparator({
    className,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
    return (
        <SelectPrimitive.Separator
            data-slot="select-separator"
            // Matches the antd menu divider: 1px colorSplit, `marginXXS 0`, inset by the p-1.
            className={cn("my-1 h-px bg-border-muted", className)}
            {...props}
        />
    )
}

function SelectScrollUpButton({
    className,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
    return (
        <SelectPrimitive.ScrollUpButton
            data-slot="select-scroll-up-button"
            className={cn("flex cursor-default items-center justify-center py-1", className)}
            {...props}
        >
            <CaretUpIcon className="size-3" />
        </SelectPrimitive.ScrollUpButton>
    )
}

function SelectScrollDownButton({
    className,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
    return (
        <SelectPrimitive.ScrollDownButton
            data-slot="select-scroll-down-button"
            className={cn("flex cursor-default items-center justify-center py-1", className)}
            {...props}
        >
            <CaretDownIcon className="size-3" />
        </SelectPrimitive.ScrollDownButton>
    )
}

export {
    Select,
    SelectGroup,
    SelectValue,
    SelectTrigger,
    SelectContent,
    SelectLabel,
    SelectItem,
    SelectSeparator,
    SelectScrollUpButton,
    SelectScrollDownButton,
    selectTriggerVariants,
}
