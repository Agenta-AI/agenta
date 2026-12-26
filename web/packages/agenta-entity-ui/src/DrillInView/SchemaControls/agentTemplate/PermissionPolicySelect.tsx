import {Fragment} from "react"

import {useT} from "@agenta/i18n"
import permissionDrawerCatalog from "@agenta/i18n/catalogs/entityUi.permissionDrawer"
import {PART, SimpleTooltip} from "@agenta/ui/composed"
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
    /** The tooltip of the option, or its second line (`helpLines`). */
    help?: string
    separatorBefore?: boolean
    /** Shown as the value, not pickable ("Custom", which only per-tool rules produce). */
    disabled?: boolean
}

export interface PermissionPolicySelectProps {
    /** Set by a `Field` around it. */
    id?: string
    value: string
    /** What the closed select says, when it says more than the option ("Custom · 2 changes"). */
    valueText?: string
    onChange: (value: string) => void
    options: readonly PermissionPolicyOption[]
    disabled?: boolean
    /** "row": a borderless word at the end of a list row. "group": the one line of a `ListGroup`. */
    variant?: "field" | "row" | "group"
    tone?: "default" | "destructive"
    /** Each option shows its help as a second line, for the agent's own policy and Agenta's tools. */
    helpLines?: boolean
    "aria-label"?: string
    "aria-describedby"?: string
}

/** What the agent may do on its own: one word per choice, with its help. */
export function PermissionPolicySelect({
    id,
    value,
    valueText,
    onChange,
    options,
    disabled,
    variant = "field",
    tone = "default",
    helpLines = false,
    "aria-label": ariaLabel,
    "aria-describedby": describedBy,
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
                    variant === "group" && ["w-full rounded-md px-2", PART.row[1], PART.rowTitle],
                    row &&
                        "h-control-sm w-auto gap-2 px-2 text-label font-medium leading-5 focus-ring hover:bg-accent disabled:hover:bg-transparent",
                    tone === "destructive" &&
                        "text-destructive disabled:text-destructive [&_.ag-caret]:text-destructive",
                )}
                aria-describedby={describedBy}
                aria-label={
                    ariaLabel ?? (id ? undefined : t("entityUi.permissionDrawer.permissionPolicy"))
                }
            >
                <SelectValue>
                    {valueText ?? options.find((option) => option.value === value)?.title ?? value}
                </SelectValue>
            </SelectTrigger>
            <SelectContent
                align={row ? "end" : undefined}
                className={row ? "w-auto min-w-40" : undefined}
            >
                {options.map((option) => (
                    <Fragment key={option.value}>
                        {option.separatorBefore ? <SelectSeparator /> : null}
                        <SimpleTooltip title={helpLines ? undefined : option.help} side="left">
                            <SelectItem
                                value={option.value}
                                disabled={option.disabled}
                                description={helpLines ? option.help : undefined}
                            >
                                {option.title}
                            </SelectItem>
                        </SimpleTooltip>
                    </Fragment>
                ))}
            </SelectContent>
        </Select>
    )
}
