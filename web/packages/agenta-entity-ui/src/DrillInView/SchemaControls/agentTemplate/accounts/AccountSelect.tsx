import type {ReactNode} from "react"

import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"
import {CircleNotchIcon, PlusIcon, WarningCircleIcon} from "@phosphor-icons/react"

/** The value of the last row, which opens the connect view and picks nothing. */
const CONNECT_ANOTHER = "__connect_another__"

export interface AccountSelectOption {
    value: string
    label: string
    /** At the end of the row ("sam@example.com" of "Use my default"). */
    meta?: string
    /** The saved account needs attention. */
    warning?: boolean
}

export interface AccountSelectProps {
    /** Set by the `Field` around it. */
    id?: string
    icon: ReactNode
    /** With no account picked, or none to pick. */
    placeholder?: string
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
    placeholder,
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
    const spinner = (
        <CircleNotchIcon aria-hidden className="size-3 animate-spin text-muted-foreground" />
    )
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
                icon={saving ? spinner : fixed ? <span /> : undefined}
            >
                <OptionIcon>{selected?.warning ? <WarningCircleIcon /> : icon}</OptionIcon>
                <SelectValue placeholder={placeholder}>
                    {selected
                        ? [selected.label, selected.meta].filter(Boolean).join(" · ")
                        : undefined}
                </SelectValue>
            </SelectTrigger>
            <SelectContent>
                {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                        <span className="flex min-w-0 items-center gap-2">
                            <OptionIcon>{option.warning ? <WarningCircleIcon /> : icon}</OptionIcon>
                            <span className="min-w-0 flex-1 truncate">{option.label}</span>
                            {option.meta ? (
                                <span className="max-w-1/2 shrink-0 truncate text-meta font-normal text-muted-foreground">
                                    {option.meta}
                                </span>
                            ) : null}
                        </span>
                    </SelectItem>
                ))}
                {options.length > 0 ? <SelectSeparator /> : null}
                <SelectItem value={CONNECT_ANOTHER}>
                    <span className="flex items-center gap-2">
                        <OptionIcon>
                            <PlusIcon />
                        </OptionIcon>
                        {connectLabel}
                    </span>
                </SelectItem>
            </SelectContent>
        </Select>
    )
}

const OptionIcon = ({children}: {children: ReactNode}) => (
    <span aria-hidden className="flex shrink-0 text-muted-foreground [&_svg]:size-3.5">
        {children}
    </span>
)
