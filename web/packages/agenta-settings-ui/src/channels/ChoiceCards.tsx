import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import {IconTile} from "@agenta/ui/composed"
import {SelectMarkCheck} from "@agenta/ui/list-table"
import {Badge, GlideList, RadioGroup, RadioGroupItem} from "@agenta/ui/ui"

export interface ChoiceCardOption<T extends string> {
    value: T
    title: string
    desc: string
    /** The Mark's icon; the Mark turns into the check when the choice is picked. */
    icon: ReactNode
    recommended?: boolean
    disabled?: boolean
}

/**
 * One choice of a few, as the Skills rows pick: each row leads with a Mark that turns into the
 * check when picked. The radio is invisible over the Mark, so the arrow keys still move the choice.
 */
export const ChoiceCards = <T extends string>({
    options,
    value,
    onChange,
    testId,
}: {
    options: ChoiceCardOption<T>[]
    value: T
    onChange: (value: T) => void
    testId?: string
}) => {
    const t = useT(channelsConnectCatalog)
    return (
        <RadioGroup
            value={value}
            onValueChange={(next) => onChange(next as T)}
            data-testid={testId}
        >
            <GlideList className="flex flex-col gap-2">
                {options.map((option) => {
                    const selected = option.value === value
                    return (
                        <label
                            key={option.value}
                            data-selected-row={selected || undefined}
                            className={`relative -mx-3 box-border flex min-h-row-double items-center gap-3 rounded-md px-3 py-1.5 ${
                                option.disabled
                                    ? "cursor-default opacity-60"
                                    : "ag-menu-row cursor-pointer"
                            }`}
                        >
                            <span className="relative inline-flex shrink-0">
                                <IconTile size={32}>{option.icon}</IconTile>
                                <RadioGroupItem
                                    value={option.value}
                                    disabled={option.disabled}
                                    aria-label={option.title}
                                    className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer appearance-none rounded-md border-0 bg-transparent opacity-0"
                                    data-testid={testId ? `${testId}-${option.value}` : undefined}
                                />
                                <SelectMarkCheck checked={selected} />
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="flex items-center gap-2 text-label font-medium text-foreground">
                                    {option.title}
                                    {option.recommended ? (
                                        <Badge className="font-normal">
                                            {t("channels.connect.recommended")}
                                        </Badge>
                                    ) : null}
                                </span>
                                <span className="text-label text-muted-foreground">
                                    {option.desc}
                                </span>
                            </span>
                        </label>
                    )
                })}
            </GlideList>
        </RadioGroup>
    )
}
