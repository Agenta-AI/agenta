import {useT} from "@agenta/i18n"
import scopeCatalog from "@agenta/i18n/catalogs/ui.scope"

import {cn} from "../../foundation/utils/cn"
import {Badge} from "../../primitives/badge"
import {Popover, PopoverContent, PopoverTrigger} from "../../primitives/popover"
import {SimpleTooltip} from "../feedback/simple-tooltip"

import {
    SCOPE_ICON,
    ScopeSwitch,
    useScopeWord,
    type ScopeLevel,
    type ScopeSwitchProps,
} from "./scope-switch"

export interface ScopeChipProps {
    value: ScopeLevel
    /** Absent: read only. Present: the chip opens the switch in a popover, stacked. */
    change?: Omit<ScopeSwitchProps, "value" | "stacked">
    tooltip?: string
}

/** An item's scope in a row: a neutral badge with the level's icon and word. */
export function ScopeChip({value, change, tooltip}: ScopeChipProps) {
    const t = useT(scopeCatalog)
    const word = useScopeWord()
    const Icon = SCOPE_ICON[value]
    const badge = (
        <Badge icon={<Icon aria-hidden />} className={cn(change && "hover:text-foreground")}>
            {word(value)}
        </Badge>
    )
    if (!change)
        return (
            <SimpleTooltip title={tooltip}>
                <span className="inline-flex shrink-0">{badge}</span>
            </SimpleTooltip>
        )
    return (
        <Popover>
            <SimpleTooltip title={tooltip}>
                <span className="inline-flex shrink-0">
                    <PopoverTrigger
                        type="button"
                        aria-label={t("ui.scope.change", {scope: word(value)})}
                        className="relative inline-flex cursor-pointer rounded-sm border-0 bg-transparent p-0 font-[inherit] focus-ring in-data-[part-size=phone]:after:absolute in-data-[part-size=phone]:after:-inset-2.5 in-data-[part-size=phone]:after:content-['']"
                    >
                        {badge}
                    </PopoverTrigger>
                </span>
            </SimpleTooltip>
            <PopoverContent
                align="end"
                collisionPadding={8}
                className="w-popover-md max-w-[calc(100vw-16px)] p-3"
            >
                <ScopeSwitch {...change} value={value} stacked="always" />
            </PopoverContent>
        </Popover>
    )
}
