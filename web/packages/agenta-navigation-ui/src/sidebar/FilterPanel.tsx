import {useState, type KeyboardEvent, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    activeSessionFiltersAtomFamily,
    MAIN_SESSIONS_SCOPE,
    resetSessionFiltersAtomFamily,
} from "@agenta/navigation/sidebar"
import {CaretRightIcon} from "@agenta/ui/icons"
import {Switch} from "@agenta/ui/ui"
import {ArchiveIcon, ArrowBendDownRightIcon, ArrowCounterClockwiseIcon} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {CHOICE_ICON, useChoiceLabels, useChoices, type Choice, type Option} from "./filterChoices"
import {MenuBack, MenuFailure, MenuItem, MenuLoading, MenuScroll, MenuSeparator} from "./menuParts"
import {MenuPanel, useSidebarMenu} from "./SidebarMenu"
import type {SwitchState} from "./SwitchMenu"

/** A longer list of agents scrolls under "All agents". */
const AGENTS_IN_VIEW = 7

/** A letter goes to the next name that starts with it. */
const moveToLetter = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[aria-checked]")]
    const at = items.findIndex((item) => item === document.activeElement)
    const letter = event.key.toLocaleLowerCase()
    ;[...items.slice(at + 1), ...items.slice(0, at + 1)]
        .find((item) => item.textContent?.trim().toLocaleLowerCase().startsWith(letter))
        ?.focus()
}

const FilterOptions = ({
    label,
    options,
    many,
    agents,
    onBack,
}: {
    label: string
    options: Option[]
    /** More than one can be on together. */
    many: boolean
    agents?: SwitchState
    onBack: () => void
}) => {
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (event.key !== "ArrowLeft") return moveToLetter(event)
        event.preventDefault()
        onBack()
    }
    const row = (option: Option) => (
        <MenuItem
            key={option.key}
            icon={option.icon}
            label={option.label}
            checked={option.checked}
            role={many ? "menuitemcheckbox" : "menuitemradio"}
            keepOpen
            onSelect={option.onSelect}
        />
    )
    const [all, ...rest] = options
    const long = many && rest.length > AGENTS_IN_VIEW
    return (
        <div onKeyDown={onKeyDown}>
            <MenuPanel label={label} className="ag-sb-slide-end">
                <MenuBack label={label} onBack={onBack} />
                {all ? row(all) : null}
                <MenuScroll long={long}>{rest.map(row)}</MenuScroll>
                {agents?.kind === "loading" ? <MenuLoading lead="tile" /> : null}
                {agents?.kind === "failed" ? <MenuFailure {...agents} /> : null}
            </MenuPanel>
        </div>
    )
}

/** A filter that is on or off. The row is the control; the switch shows its state. */
const SwitchRow = ({
    icon,
    label,
    on,
    onChange,
}: {
    icon: ReactNode
    label: string
    on: boolean
    onChange: (on: boolean) => void
}) => (
    <div className="ag-sb-beside">
        <MenuItem
            icon={icon}
            label={label}
            role="menuitemcheckbox"
            ariaChecked={on}
            keepOpen
            onSelect={() => onChange(!on)}
        />
        <Switch
            size="sm"
            checked={on}
            tabIndex={-1}
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-2 z-[2] my-auto data-[state=checked]:bg-primary"
        />
    </div>
)

/** Every filter of a list; a filter with values opens them in its place. */
export const FilterPanel = ({
    scope,
    agents,
    choice,
    onChoice,
}: {
    scope: string
    agents: SwitchState
    choice: Choice | null
    onChoice: (choice: Choice | null) => void
}) => {
    const t = useT(sidebarCatalog)
    const {close} = useSidebarMenu()
    const {filters, setFilters, options, valueOf} = useChoices(scope, agents)
    const active = useAtomValue(activeSessionFiltersAtomFamily(scope)).length
    const reset = useSetAtom(resetSessionFiltersAtomFamily(scope))
    const labels = useChoiceLabels()
    const [came, setCame] = useState(false)
    if (choice && !came) setCame(true)

    if (choice)
        return (
            <FilterOptions
                key={choice}
                label={labels[choice]}
                options={options[choice]}
                many={choice === "agentIds"}
                agents={choice === "agentIds" ? agents : undefined}
                onBack={() => onChoice(null)}
            />
        )

    const choiceRow = (key: Choice) => (
        <MenuItem
            icon={CHOICE_ICON[key]}
            label={labels[key]}
            keepOpen
            className="ag-sb-choice"
            end={
                <span className="flex min-w-0 shrink items-center gap-1.5 text-body-sm text-muted-foreground">
                    <span className="ag-sb-item-value truncate">{valueOf(key)}</span>
                    <CaretRightIcon size={12} className="shrink-0" />
                </span>
            }
            onSelect={() => onChoice(key)}
        />
    )
    // One agent's sidebar has one agent, by day.
    const main = scope === MAIN_SESSIONS_SCOPE
    return (
        <div
            onKeyDown={(event) => {
                if (event.key !== "ArrowRight" || !(event.target instanceof HTMLElement)) return
                if (!event.target.classList.contains("ag-sb-choice")) return
                event.preventDefault()
                event.target.click()
            }}
        >
            <MenuPanel
                key="filters"
                label={t("sidebar.filterSessions")}
                className={came ? "ag-sb-slide-start" : undefined}
            >
                {main ? (
                    <>
                        {choiceRow("groupBy")}
                        <MenuSeparator />
                    </>
                ) : null}
                {choiceRow("type")}
                {main ? choiceRow("agentIds") : null}
                {choiceRow("status")}
                {choiceRow("activity")}
                <SwitchRow
                    icon={<ArchiveIcon size={16} />}
                    label={t("sidebar.filter.onlyArchived")}
                    on={filters.archivedOnly}
                    onChange={(archivedOnly) => setFilters({archivedOnly})}
                />
                <SwitchRow
                    icon={<ArrowBendDownRightIcon size={16} />}
                    label={t("sidebar.filter.showStarted")}
                    on={filters.childSessions}
                    onChange={(childSessions) => setFilters({childSessions})}
                />
                <MenuSeparator />
                <MenuItem
                    icon={<ArrowCounterClockwiseIcon size={16} />}
                    label={
                        active > 1
                            ? t("sidebar.filter.resetMany", {count: active})
                            : t("sidebar.filter.reset")
                    }
                    disabled={active === 0}
                    onSelect={() => {
                        reset()
                        close()
                    }}
                />
            </MenuPanel>
        </div>
    )
}
