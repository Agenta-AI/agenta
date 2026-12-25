import type {ReactNode} from "react"

import {
    cn,
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"
import {CircleNotchIcon, PlusIcon} from "@phosphor-icons/react"

/** The value of the last row, which opens the connect view and picks nothing. */
const CONNECT_ANOTHER = "__connect_another__"

export interface AccountSelectOption {
    value: string
    label: string
    /** After the label ("sam@example.com" next to "Use my default"). */
    meta?: string
    /** The saved account needs attention. */
    warning?: boolean
}

export interface AccountSelectProps {
    /** Set by the `Field` around it. */
    id?: string
    icon: ReactNode
    value: string
    options: AccountSelectOption[]
    onChange: (value: string) => void
    onConnect: () => void
    connectLabel: string
    disabled?: boolean
    saving?: boolean
    /** One account and no other choice: no caret. */
    fixed?: boolean
}

/** The accounts of an app, then a row that connects another one. */
export function AccountSelect({
    id,
    icon,
    value,
    options,
    onChange,
    onConnect,
    connectLabel,
    disabled = false,
    saving = false,
    fixed = false,
}: AccountSelectProps) {
    const selected = options.find((option) => option.value === value)
    return (
        <Select
            value={selected ? value : ""}
            onValueChange={(next) => (next === CONNECT_ANOTHER ? onConnect() : onChange(next))}
            disabled={disabled || saving || fixed}
        >
            <SelectTrigger
                id={id}
                aria-busy={saving || undefined}
                className="gap-2"
                icon={
                    saving ? (
                        <CircleNotchIcon
                            aria-hidden
                            className="size-3 animate-spin text-muted-foreground"
                        />
                    ) : fixed ? (
                        <span />
                    ) : undefined
                }
            >
                <span aria-hidden className="flex shrink-0 text-muted-foreground [&_svg]:size-4">
                    {icon}
                </span>
                <SelectValue>{selected ? <OptionText option={selected} /> : null}</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                        <OptionText option={option} />
                    </SelectItem>
                ))}
                <SelectSeparator />
                <SelectItem value={CONNECT_ANOTHER}>
                    <span className="flex items-center gap-2">
                        <PlusIcon aria-hidden />
                        {connectLabel}
                    </span>
                </SelectItem>
            </SelectContent>
        </Select>
    )
}

function OptionText({option}: {option: AccountSelectOption}) {
    return (
        <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{option.label}</span>
            {option.meta ? (
                <span
                    className={cn(
                        "min-w-0 shrink-0 text-meta",
                        option.warning ? "text-warning" : "text-muted-foreground",
                    )}
                >
                    {option.meta}
                </span>
            ) : null}
        </span>
    )
}
