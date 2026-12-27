import {useState, type KeyboardEvent, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    activeSessionFiltersAtomFamily,
    MAIN_SESSIONS_SCOPE,
    resetSessionFiltersAtomFamily,
} from "@agenta/navigation/sidebar"
import {Switch} from "@agenta/ui/ui"
import {
    ArchiveIcon,
    ArrowBendDownRightIcon,
    ArrowCounterClockwiseIcon,
    CaretRightIcon,
    ClockIcon,
    PulseIcon,
    RobotIcon,
    RowsIcon,
    SquaresFourIcon,
} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {useChoiceLabels, useChoices, type Choice, type Option} from "./filterChoices"
import {
    MENU_SEARCH_FROM,
    MenuBack,
    MenuFailure,
    MenuItem,
    MenuLoading,
    MenuNote,
    MenuScroll,
    MenuSearch,
    MenuSeparator,
} from "./menuParts"
import {MenuPanel, useSidebarMenu} from "./SidebarMenu"
import {matchesText, type SwitchState} from "./SwitchMenu"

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
    const t = useT(sidebarCatalog)
    const {sheet} = useSidebarMenu()
    const [search, setSearch] = useState("")
    const long = options.length > MENU_SEARCH_FROM
    const shown = long ? options.filter((option) => matchesText(option.label, search)) : options
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "ArrowLeft" || event.target instanceof HTMLInputElement) return
        event.preventDefault()
        onBack()
    }
    return (
        <div onKeyDown={onKeyDown}>
            <MenuPanel label={label} className="ag-sb-slide-end">
                {long ? (
                    <MenuSearch
                        label={t("sidebar.search")}
                        value={search}
                        onChange={setSearch}
                        onEnter={() => shown[0]?.onSelect()}
                    />
                ) : null}
                <MenuBack label={label} onBack={onBack} />
                <MenuScroll long={long}>
                    {shown.map((option) => (
                        <MenuItem
                            key={option.key}
                            icon={sheet ? null : <span aria-hidden className="size-4 shrink-0" />}
                            label={option.label}
                            checked={option.checked}
                            role={many ? "menuitemcheckbox" : "menuitemradio"}
                            keepOpen
                            onSelect={option.onSelect}
                        />
                    ))}
                </MenuScroll>
                {shown.length ? null : (
                    <MenuNote>{t("sidebar.noAgentMatch", {search: search.trim()})}</MenuNote>
                )}
                {agents?.kind === "loading" ? <MenuLoading /> : null}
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

    const choiceRow = (key: Choice, icon: ReactNode) => (
        <MenuItem
            icon={icon}
            label={labels[key]}
            keepOpen
            className="ag-sb-choice"
            end={
                <span className="flex min-w-0 shrink items-center gap-1.5 text-body-sm text-muted-foreground">
                    <span className="truncate">{valueOf(key)}</span>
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
                        {choiceRow("groupBy", <RowsIcon size={16} />)}
                        <MenuSeparator />
                    </>
                ) : null}
                {choiceRow("type", <SquaresFourIcon size={16} />)}
                {main ? choiceRow("agentIds", <RobotIcon size={16} />) : null}
                {choiceRow("status", <PulseIcon size={16} />)}
                {choiceRow("activity", <ClockIcon size={16} />)}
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
