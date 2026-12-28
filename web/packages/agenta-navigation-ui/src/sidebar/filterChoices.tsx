import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sessionFiltersAtomFamily, type SessionFilters} from "@agenta/navigation/sidebar"
import {AutomationIcon} from "@agenta/ui/icons"
import {
    CalendarBlankIcon,
    CalendarDotIcon,
    CalendarDotsIcon,
    ChatsIcon,
    ClockIcon,
    ListIcon,
    PauseIcon,
    PulseIcon,
    RobotIcon,
    RowsIcon,
    SquaresFourIcon,
} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {SessionMarkGlyph} from "./SessionMarkIcon"
import type {SwitchState} from "./SwitchMenu"

/** One filter that takes a value. */
export type Choice = "groupBy" | "type" | "agentIds" | "status" | "activity"

export interface Option {
    key: string
    label: string
    icon: ReactNode
    checked: boolean
    onSelect: () => void
}

/** The icon of a filter. Its "All" has the same one. */
export const CHOICE_ICON: Record<Choice, ReactNode> = {
    groupBy: <RowsIcon size={16} />,
    type: <SquaresFourIcon size={16} />,
    agentIds: <RobotIcon size={16} />,
    status: <PulseIcon size={16} />,
    activity: <ClockIcon size={16} />,
}

/** One filter with a few values: its words, its options and the change each makes. */
export const useChoices = (scope: string, agents: SwitchState) => {
    const t = useT(sidebarCatalog)
    const [filters, setFilters] = useAtom(sessionFiltersAtomFamily(scope))
    const one = <K extends "groupBy" | "type" | "status" | "activity">(
        key: K,
        values: readonly {value: SessionFilters[K]; label: string; icon: ReactNode}[],
    ): Option[] =>
        values.map(({value, label, icon}) => ({
            key: value,
            label,
            icon,
            checked: filters[key] === value,
            onSelect: () => setFilters({[key]: value}),
        }))
    const {agentIds} = filters
    const agentOptions: Option[] =
        agents.kind === "ready"
            ? agents.entries.map(({key, name, icon}) => ({
                  key,
                  label: name,
                  icon,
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
            {value: "agent", label: t("sidebar.filter.agent"), icon: CHOICE_ICON.agentIds},
            {value: "date", label: t("sidebar.filter.date"), icon: <CalendarBlankIcon size={16} />},
            {value: "status", label: t("sidebar.filter.status"), icon: CHOICE_ICON.status},
            {value: "none", label: t("sidebar.filter.none"), icon: <ListIcon size={16} />},
        ]),
        type: one("type", [
            {value: "all", label: t("sidebar.filter.all"), icon: CHOICE_ICON.type},
            {value: "chat", label: t("sidebar.filter.chat"), icon: <ChatsIcon size={16} />},
            {
                value: "automation",
                label: t("sidebar.filter.automation"),
                icon: <AutomationIcon size={16} />,
            },
        ]),
        agentIds: [
            {
                key: "all",
                label: t("sidebar.filter.allAgents"),
                icon: CHOICE_ICON.agentIds,
                checked: agentIds.length === 0,
                onSelect: () => setFilters({agentIds: []}),
            },
            ...agentOptions,
        ],
        status: one("status", [
            {value: "all", label: t("sidebar.filter.all"), icon: CHOICE_ICON.status},
            {
                value: "running",
                label: t("sidebar.mark.running"),
                icon: <SessionMarkGlyph mark="running" size={16} />,
            },
            {
                value: "waiting",
                label: t("sidebar.status.waiting"),
                icon: <SessionMarkGlyph mark="waiting" size={16} />,
            },
            {value: "idle", label: t("sidebar.status.idle"), icon: <PauseIcon size={16} />},
        ]),
        activity: one("activity", [
            {value: "all", label: t("sidebar.filter.allTime"), icon: CHOICE_ICON.activity},
            {value: "24h", label: t("sidebar.filter.last24h"), icon: <CalendarDotIcon size={16} />},
            {value: "7d", label: t("sidebar.filter.last7d"), icon: <CalendarDotsIcon size={16} />},
            {
                value: "30d",
                label: t("sidebar.filter.last30d"),
                icon: <CalendarBlankIcon size={16} />,
            },
        ]),
    }
    const valueOf = (choice: Choice) => {
        if (choice === "agentIds" && agentIds.length > 1)
            return t("sidebar.filter.agents", {count: agentIds.length})
        return options[choice].find((option) => option.checked)?.label ?? ""
    }
    return {filters, setFilters, options, valueOf}
}

export const useChoiceLabels = (): Record<Choice, string> => {
    const t = useT(sidebarCatalog)
    return {
        groupBy: t("sidebar.filter.groupBy"),
        type: t("sidebar.filter.type"),
        agentIds: t("sidebar.filter.agent"),
        status: t("sidebar.filter.status"),
        activity: t("sidebar.filter.activity"),
    }
}
