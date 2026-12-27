import {useCallback, useRef, useState, type KeyboardEvent, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    activeSessionFiltersAtomFamily,
    MAIN_SESSIONS_SCOPE,
    resetSessionFiltersAtomFamily,
    sessionFiltersAtomFamily,
    type SessionFilters,
} from "@agenta/navigation/sidebar"
import {Button, Switch} from "@agenta/ui/ui"
import {
    ArchiveIcon,
    ArrowBendDownRightIcon,
    ArrowCounterClockwiseIcon,
    CaretRightIcon,
    ClockIcon,
    FunnelIcon,
    PulseIcon,
    RobotIcon,
    RowsIcon,
    SquaresFourIcon,
} from "@phosphor-icons/react"
import {useAtom, useAtomValue, useSetAtom} from "jotai"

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
import {SidebarIconButton} from "./SidebarIconButton"
import {MenuPanel, SidebarMenu, useSidebarMenu} from "./SidebarMenu"
import {matchesText, type SwitchState} from "./SwitchMenu"
import {useSidebarView} from "./view"

type Choice = "groupBy" | "type" | "agentIds" | "status" | "activity"

interface Option {
    key: string
    label: string
    checked: boolean
    onSelect: () => void
}

/** One filter with a few values: its words, its options and the change each makes. */
const useChoices = (scope: string, agents: SwitchState) => {
    const t = useT(sidebarCatalog)
    const [filters, setFilters] = useAtom(sessionFiltersAtomFamily(scope))
    const one = <K extends "groupBy" | "type" | "status" | "activity">(
        key: K,
        values: readonly (readonly [SessionFilters[K], string])[],
    ): Option[] =>
        values.map(([value, label]) => ({
            key: value,
            label,
            checked: filters[key] === value,
            onSelect: () => setFilters({[key]: value}),
        }))
    const {agentIds} = filters
    const agentOptions: Option[] =
        agents.kind === "ready"
            ? agents.entries.map(({key, name}) => ({
                  key,
                  label: name,
                  checked: agentIds.includes(key),
                  onSelect: () =>
                      setFilters({
                          agentIds: agentIds.includes(key)
                              ? agentIds.filter((id) => id !== key)
                              : [...agentIds, key],
                      }),
              }))
            : []
    const options: Record<Choice, Option[]> = {
        groupBy: one("groupBy", [
            ["agent", t("sidebar.filter.agent")],
            ["date", t("sidebar.filter.date")],
            ["status", t("sidebar.filter.status")],
            ["none", t("sidebar.filter.none")],
        ]),
        type: one("type", [
            ["all", t("sidebar.filter.all")],
            ["chat", t("sidebar.filter.chat")],
            ["automation", t("sidebar.filter.automation")],
        ]),
        agentIds: [
            {
                key: "all",
                label: t("sidebar.filter.allAgents"),
                checked: agentIds.length === 0,
                onSelect: () => setFilters({agentIds: []}),
            },
            ...agentOptions,
        ],
        status: one("status", [
            ["all", t("sidebar.filter.all")],
            ["running", t("sidebar.mark.running")],
            ["waiting", t("sidebar.status.waiting")],
            ["idle", t("sidebar.status.idle")],
        ]),
        activity: one("activity", [
            ["all", t("sidebar.filter.allTime")],
            ["24h", t("sidebar.filter.last24h")],
            ["7d", t("sidebar.filter.last7d")],
            ["30d", t("sidebar.filter.last30d")],
        ]),
    }
    const valueOf = (choice: Choice) => {
        if (choice === "agentIds" && agentIds.length > 1)
            return t("sidebar.filter.agents", {count: agentIds.length})
        return options[choice].find((option) => option.checked)?.label ?? ""
    }
    return {filters, setFilters, options, valueOf}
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

const FilterPanel = ({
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

const useChoiceLabels = (): Record<Choice, string> => {
    const t = useT(sidebarCatalog)
    return {
        groupBy: t("sidebar.filter.groupBy"),
        type: t("sidebar.filter.type"),
        agentIds: t("sidebar.filter.agent"),
        status: t("sidebar.filter.status"),
        activity: t("sidebar.filter.activity"),
    }
}

/** The filters of one session list: the button on the first heading's line, and its menu. */
export const FilterMenu = ({
    scope,
    agents,
    onOpen,
}: {
    scope: string
    agents: SwitchState
    /** The agents are read only once the menu opens. */
    onOpen?: () => void
}) => {
    const t = useT(sidebarCatalog)
    const {surface} = useSidebarView()
    const active = useAtomValue(activeSessionFiltersAtomFamily(scope)).length
    const labels = useChoiceLabels()
    const [open, setOpen] = useState(false)
    const [choice, setChoice] = useState<Choice | null>(null)
    const button = useRef<HTMLButtonElement>(null)
    const [toEdge, setToEdge] = useState(0)
    const onOpenChange = useCallback(
        (next: boolean) => {
            setOpen(next)
            if (next) {
                setChoice(null)
                const line = button.current?.closest(".ag-sb-list-action")
                if (line && button.current)
                    setToEdge(
                        line.getBoundingClientRect().right -
                            button.current.getBoundingClientRect().right,
                    )
                onOpen?.()
            }
        },
        [onOpen],
    )
    const name = t("sidebar.filterSessions")
    return (
        <SidebarMenu
            open={open}
            onOpenChange={onOpenChange}
            title={choice && surface === "phone" ? labels[choice] : name}
            onBack={choice ? () => setChoice(null) : undefined}
            // Beside the sidebar, not beside the button: the list stays in view.
            sideOffset={toEdge + 4}
            alignOffset={-12}
            trigger={
                active ? (
                    <Button
                        ref={button}
                        type="button"
                        variant="secondary"
                        size="xs"
                        aria-label={t("sidebar.filterSessionsOn", {count: active})}
                        className="ag-sb-tap gap-1 px-1.5 text-caption tabular-nums"
                    >
                        <FunnelIcon />
                        {active}
                    </Button>
                ) : (
                    <SidebarIconButton ref={button} label={name} side="bottom" align="end">
                        <FunnelIcon />
                    </SidebarIconButton>
                )
            }
        >
            <FilterPanel scope={scope} agents={agents} choice={choice} onChoice={setChoice} />
        </SidebarMenu>
    )
}
