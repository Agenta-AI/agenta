import {Fragment} from "react"

import {useT} from "@agenta/i18n"
import permissionDrawerCatalog from "@agenta/i18n/catalogs/entityUi.permissionDrawer"
import {SimpleTooltip} from "@agenta/ui/composed"
import {
    cn,
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"

export interface PermissionPolicyOption {
    value: string
    title: string
    /** The tooltip of the option. */
    help?: string
    separatorBefore?: boolean
    /** Shown as the value, not pickable ("Custom", which only per-tool rules produce). */
    disabled?: boolean
}

export interface PermissionPolicySelectProps {
    /** Set by a `Field` around it. */
    id?: string
    value: string
    onChange: (value: string) => void
    options: readonly PermissionPolicyOption[]
    disabled?: boolean
    /**
     * "row": a borderless word with a caret, at the end of a list row. "group": the one line of a
     * `ListGroup`, whose border it takes.
     */
    variant?: "field" | "row" | "group"
    tone?: "default" | "destructive"
    "aria-label"?: string
}

/** What the agent may do on its own: one word per choice, its help in a tooltip. */
export function PermissionPolicySelect({
    id,
    value,
    onChange,
    options,
    disabled,
    variant = "field",
    tone = "default",
    "aria-label": ariaLabel,
}: PermissionPolicySelectProps) {
    const t = useT(permissionDrawerCatalog)
    const row = variant === "row"
    return (
        <Select value={value} onValueChange={onChange} disabled={disabled}>
            <SelectTrigger
                id={id}
                variant={variant === "field" ? "default" : "ghost"}
                size={row ? "sm" : "default"}
                className={cn(
                    variant === "group" &&
                        "min-h-row-single w-full rounded-lg px-2 text-label font-medium in-data-[part-size=phone]:min-h-11",
                    row &&
                        "h-7 w-auto gap-2 px-2 font-medium focus-ring hover:bg-accent disabled:bg-transparent",
                    tone === "destructive" && "text-destructive [&_.ag-caret]:text-destructive",
                )}
                aria-label={
                    ariaLabel ?? (id ? undefined : t("entityUi.permissionDrawer.permissionPolicy"))
                }
            >
                <SelectValue>
                    {options.find((option) => option.value === value)?.title ?? value}
                </SelectValue>
            </SelectTrigger>
            <SelectContent
                align={row ? "end" : undefined}
                className={row ? "w-auto min-w-40" : undefined}
            >
                {options.map((option) => (
                    <Fragment key={option.value}>
                        {option.separatorBefore ? <SelectSeparator /> : null}
                        <SimpleTooltip title={option.help} side="left">
                            <SelectItem value={option.value} disabled={option.disabled}>
                                {option.title}
                            </SelectItem>
                        </SimpleTooltip>
                    </Fragment>
                ))}
            </SelectContent>
        </Select>
    )
}
