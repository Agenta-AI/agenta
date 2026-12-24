import type {ComponentType, ReactNode} from "react"

import {useT} from "@agenta/i18n"
import scopeCatalog from "@agenta/i18n/catalogs/ui.scope"
import {Buildings, Lock, UsersThree, type IconProps} from "@phosphor-icons/react"

import {FieldHelp} from "../../primitives/field-help"

import {ChoiceSwitch, type ChoiceSwitchProps} from "./choice-switch"

/** Who can use an item, narrow to wide. API words (owner, user, private) stop at the caller. */
export type ScopeLevel = "me" | "project" | "organization"

export const SCOPE_ORDER: readonly ScopeLevel[] = ["me", "project", "organization"]

export const SCOPE_ICON: Record<ScopeLevel, ComponentType<IconProps>> = {
    me: Lock,
    project: UsersThree,
    organization: Buildings,
}

/** The level's one word: Only me, Project, Organization. */
export const useScopeWord = (): ((level: ScopeLevel) => string) => {
    const t = useT(scopeCatalog)
    return (level) => t(`ui.scope.${level}`)
}

export interface ScopeSwitchProps<Level extends ScopeLevel = ScopeLevel> {
    value: Level
    /** The levels this surface allows, in any order; drawn narrow to wide. */
    levels: readonly Level[]
    onChange: (next: Level) => void
    /** The visible label and the group's name. Default "Who can use it". */
    label?: string
    hideLabel?: boolean
    /** The "?" beside the label. */
    help?: ReactNode
    /** Replaces the default sentence of a level. */
    notes?: Partial<Record<Level, string>>
    /** A level that shows and cannot be picked, and why. */
    blocked?: Partial<Record<Level, string>>
    saving?: boolean
    disabled?: boolean
    /** Default "auto": one under the other below 360px. */
    stacked?: ChoiceSwitchProps<Level>["stacked"]
}

/** The one scope control: the levels side by side, each with an icon and a sentence. */
export function ScopeSwitch<Level extends ScopeLevel>({
    value,
    levels,
    onChange,
    label: labelProp,
    hideLabel = false,
    help,
    notes,
    blocked,
    saving,
    disabled,
    stacked = "auto",
}: ScopeSwitchProps<Level>) {
    const t = useT(scopeCatalog)
    const word = useScopeWord()
    const label = labelProp ?? t("ui.scope.label")
    const shown = SCOPE_ORDER.filter((level): level is Level =>
        (levels as readonly ScopeLevel[]).includes(level),
    )
    return (
        <div data-slot="scope-switch" className="flex min-w-0 flex-col gap-1">
            {hideLabel ? null : (
                <div className="flex min-h-5 items-center gap-1 text-label font-medium text-foreground">
                    {label}
                    {help ? <FieldHelp label={label}>{help}</FieldHelp> : null}
                </div>
            )}
            <ChoiceSwitch
                value={value}
                choices={shown.map((level) => {
                    const Icon: ComponentType<IconProps> = SCOPE_ICON[level]
                    return {
                        value: level,
                        label: word(level),
                        icon: <Icon aria-hidden />,
                        note: notes?.[level] ?? t(`ui.scope.${level}Note`),
                        disabledReason: blocked?.[level],
                    }
                })}
                onChange={onChange}
                aria-label={label}
                saving={saving}
                disabled={disabled}
                stacked={stacked}
            />
        </div>
    )
}
