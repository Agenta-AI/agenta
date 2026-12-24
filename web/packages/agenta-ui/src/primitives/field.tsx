import * as React from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {cva, type VariantProps} from "class-variance-authority"

import {cn} from "../foundation/utils/cn"

import {FieldHelp} from "./field-help"
import {Label} from "./label"

/**
 * Field — the label-over-control consolidation primitive in @agenta/ui, following shadcn's
 * source conventions (no `forwardRef`, `data-slot` on every part). It replaces the three
 * hand-rolled wrappers this package shipped: `LabeledField` (label + info-tooltip + layout),
 * `LabelInput` (label + required asterisk), and the label side of form rows.
 *
 * Composition, not props-soup: it renders the package's own `Label` + `FieldHelp`. A label sits
 * above (vertical) or beside (horizontal) a control SLOT (`children`), with an optional
 * required asterisk, an info tooltip, a description under the label, and an error/help line
 * under the control.
 *
 * Accessibility: the label associates with its control via `htmlFor`. If no `htmlFor` is given
 * and the single child has no `id`, Field generates one (`useId`) and injects it into the
 * child, so the association is automatic and axe stays clean. The description and error lines
 * are announced the same way — injected as `aria-describedby`, with `aria-invalid` on an
 * errored control — so a field that refuses an entry says so to more than the eye.
 *
 * Parity target is the current `LabeledField` rendering: label `font-medium` + `text-foreground`
 * (colorText), 12px at the default size, 4px gap to the control; asterisk `text-destructive`
 * (colorError); info icon in `colorTextDescription`; description in `colorTextDescription`.
 * Colour/geometry come from tokens — no raw hex, no raw px (bar the noted icon size).
 */

// Label typography by size — xs/sm/md → text-label / text-body / text-title.
const fieldLabelVariants = cva("font-medium", {
    variants: {
        size: {
            xs: "text-label",
            sm: "text-body",
            md: "text-title",
        },
    },
    defaultVariants: {size: "xs"},
})

// Outer gap (vertical direction) — mirrors LabeledField's gap="xs"|"sm"|"md" → gap-1/2/3.
const GAP_CLASS = {
    xs: "gap-1",
    sm: "gap-2",
    md: "gap-3",
} as const

export interface FieldProps extends VariantProps<typeof fieldLabelVariants> {
    /** Field label. Rendered inside a `<label>` associated with the control. */
    label?: React.ReactNode
    /** Appends a muted "Required" after the label. */
    required?: boolean
    /** Appends a muted "Optional" after the label, for an optional field among required ones. */
    optional?: boolean
    /** Field help beside the label (`FieldHelp`: a tooltip, a tap popover on touch). */
    tooltip?: React.ReactNode
    /** Side the tooltip opens on. Mirrors LabeledField's `tooltipPlacement`. Defaults to `right`. */
    tooltipPlacement?: "top" | "right" | "bottom" | "left"
    /** A control at the end of the label row: a view switch, or the switch of a settings row. */
    labelEnd?: React.ReactNode
    /** Characters used of the limit, at the end of the label row; red when over it. */
    counter?: {value: number; max: number}
    /** Help text under the label, in `colorTextDescription`. */
    description?: React.ReactNode
    /** Error / help line under the control, in `colorError`. */
    error?: React.ReactNode
    /**
     * Marks the field invalid without a message: reddens the label, pairing with the control's own
     * `aria-invalid` border. For "this is missing" states where a text error would just be noise.
     */
    invalid?: boolean
    /** Layout direction. `vertical` (default) stacks; `horizontal` puts the label beside the control. */
    direction?: "vertical" | "horizontal"
    /**
     * Boxed layout (was `LabelInput`): wraps the label + control in a bordered container with the
     * label inside, for compact credential-style fields. Expects a borderless (ghost) control.
     * Vertical only.
     */
    boxed?: boolean
    /** Gap between label block and control (vertical only). Defaults to `xs` (4px). */
    gap?: keyof typeof GAP_CLASS
    /** Associates the label with the control. Omit to auto-generate + inject an id into the child. */
    htmlFor?: string
    /** Marks the field disabled (dims the label via `data-disabled`). Does not disable the control. */
    disabled?: boolean
    /** The control. */
    /** The control; null for a label row whose control sits in `labelEnd`. */
    children: React.ReactNode
    className?: string
}

function Field({
    label,
    required = false,
    optional = false,
    tooltip,
    tooltipPlacement = "right",
    labelEnd,
    counter,
    description,
    error,
    invalid = false,
    direction = "vertical",
    gap = "xs",
    size,
    htmlFor,
    disabled = false,
    boxed = false,
    children,
    className,
}: FieldProps) {
    const t = useT(uiControlsCatalog)
    const autoId = React.useId()
    const child = React.isValidElement<{
        id?: string
        "aria-describedby"?: string
        "aria-invalid"?: boolean
    }>(children)
        ? children
        : null
    const childId = child?.props.id
    // Only claim an id we can guarantee exists on a control, so `htmlFor` is never dangling.
    const controlId = htmlFor ?? childId ?? (child ? autoId : undefined)

    // The description and the error are ANNOUNCED, not just painted. Without this a screen
    // reader met a control that silently stopped working — the MCP connect dialog's Continue
    // button went dead on a duplicate name with no announced reason, reported unchanged in
    // three QA rounds (round 4, D4). Every Field with an error had the same gap, so it is
    // closed here rather than at one call site.
    const descriptionId = description != null && controlId ? `${controlId}-description` : undefined
    const errorId = error != null && controlId ? `${controlId}-error` : undefined
    const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined

    const controlProps: {
        id?: string
        "aria-invalid"?: true
        "aria-describedby"?: string
    } = {}
    if (child && !htmlFor && !childId) controlProps.id = controlId
    if (child && (invalid || error != null)) controlProps["aria-invalid"] = true
    if (child && describedBy) {
        // A control that already names its own description keeps it; this only adds to it.
        const own = child.props["aria-describedby"]
        controlProps["aria-describedby"] = own ? `${own} ${describedBy}` : describedBy
    }
    const control =
        child && Object.keys(controlProps).length > 0
            ? React.cloneElement(child, controlProps)
            : children

    const isHorizontal = direction === "horizontal"

    const errorLine = error != null && (
        <span id={errorId} data-slot="field-error" className="text-meta text-destructive">
            {error}
        </span>
    )

    const header = (label != null || description != null) && (
        <div data-slot="field-header" className="flex flex-col gap-0.5">
            {label != null && (
                <div data-slot="field-label-row" className="flex items-center gap-1">
                    <Label
                        htmlFor={controlId}
                        data-slot="field-label"
                        className={cn(
                            fieldLabelVariants({size}),
                            isHorizontal && "flex-shrink-0",
                            invalid && "text-destructive",
                        )}
                    >
                        <span data-slot="field-label-text">
                            {label}
                            {required || optional ? (
                                // A word, not a red asterisk: status needs a word (COLOR-03).
                                <span
                                    data-slot={required ? "field-required" : "field-optional"}
                                    className="ml-1.5 text-meta font-normal text-muted-foreground"
                                >
                                    {required
                                        ? t("ui.controls.required")
                                        : t("ui.controls.optional")}
                                </span>
                            ) : null}
                        </span>
                    </Label>
                    {tooltip != null && (
                        <FieldHelp label={t("ui.controls.moreInformation")} side={tooltipPlacement}>
                            {tooltip}
                        </FieldHelp>
                    )}
                    {labelEnd != null && <div className="ml-auto flex min-w-0">{labelEnd}</div>}
                    {counter ? (
                        <span
                            data-slot="field-counter"
                            className={cn(
                                "ml-auto shrink-0 text-meta tabular-nums",
                                counter.value > counter.max
                                    ? "text-destructive"
                                    : "text-muted-foreground",
                            )}
                        >
                            {counter.value}/{counter.max}
                        </span>
                    ) : null}
                </div>
            )}
            {description != null && (
                <span
                    id={descriptionId}
                    data-slot="field-description"
                    className="text-meta text-muted-foreground"
                >
                    {description}
                </span>
            )}
        </div>
    )

    if (isHorizontal) {
        return (
            <div
                data-slot="field"
                data-disabled={disabled || undefined}
                className={cn("flex items-center gap-2", className)}
            >
                {header}
                <div data-slot="field-control" className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {control}
                    {errorLine}
                </div>
            </div>
        )
    }

    return (
        <div
            data-slot="field"
            data-disabled={disabled || undefined}
            className={cn(
                "flex flex-col",
                boxed
                    ? "gap-0 rounded-lg border border-solid border-border p-1 pl-2.5"
                    : GAP_CLASS[gap],
                className,
            )}
        >
            {header}
            {control}
            {errorLine}
        </div>
    )
}

export {Field, fieldLabelVariants}
