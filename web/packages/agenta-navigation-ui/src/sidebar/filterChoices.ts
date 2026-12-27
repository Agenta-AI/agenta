import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sessionFiltersAtomFamily, type SessionFilters} from "@agenta/navigation/sidebar"
import {useAtom} from "jotai"

import type {SwitchState} from "./SwitchMenu"

/** One filter that takes a value. */
export type Choice = "groupBy" | "type" | "agentIds" | "status" | "activity"

export interface Option {
    key: string
    label: string
    checked: boolean
    onSelect: () => void
}

/** One filter with a few values: its words, its options and the change each makes. */
export const useChoices = (scope: string, agents: SwitchState) => {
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
