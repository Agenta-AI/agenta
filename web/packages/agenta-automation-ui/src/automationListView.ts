import {createT} from "@agenta/i18n"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import type {ListTableView} from "@agenta/ui/list-table"

import {
    automationStatus,
    automationStatusLabel,
    type Automation,
    type AutomationStatus,
} from "./automationModel"

/**
 * Filter, sort and group for the automations list — pure, so the screen renders what this returns
 * rather than deriving it inline.
 *
 * The three live together because they compose in one order and only one: narrow, then order,
 * then cut into runs. Splitting them across the screen's render would let a future sort silently
 * run before a filter, which is exactly the bug that produces a group header with nothing under
 * it.
 */

export type AutomationTypeFilter = "all" | "schedule" | "event"
/** `attention` is a run outcome (W6), so the filter offers only the two states a trigger has. */
export type AutomationStatusFilter = "all" | "working" | "paused"
export type AutomationSort = "updated" | "name"
export type AutomationGrouping = "none" | "type" | "status" | "agent"

export interface AutomationListView {
    type: AutomationTypeFilter
    status: AutomationStatusFilter
    /** An agent id, or `"all"`. */
    agent: string
    sort: AutomationSort
    group: AutomationGrouping
    /** Rows or cards. A display preference, like `group`, never a filter. */
    mode: ListTableView
}

export const DEFAULT_AUTOMATION_LIST_VIEW: AutomationListView = {
    type: "all",
    status: "all",
    agent: "all",
    sort: "updated",
    group: "type",
    mode: "list",
}

export interface AutomationGroup {
    key: string
    /** `null` under `group: "none"` — the screen draws no header for it. */
    label: string | null
    automations: Automation[]
}

const tNow = createT(automationsModelCatalog, automationsPanelCatalog)

export const automationTypeLabel = (kind: "schedule" | "event"): string =>
    kind === "schedule"
        ? tNow("automations.model.typeSchedule")
        : tNow("automations.model.typeEvent")

/**
 * How many of the view's five controls are off their default.
 *
 * Sort counts alongside the filters even though it hides nothing: what this answers is whether
 * the table is showing what it shows by default, and a re-sorted table is not. The mode does
 * not count: cards over the same rows are still the rows the table shows by default.
 */
const automationListViewChanges = (view: AutomationListView): number =>
    (Object.keys(DEFAULT_AUTOMATION_LIST_VIEW) as (keyof AutomationListView)[]).filter(
        (key) => key !== "mode" && view[key] !== DEFAULT_AUTOMATION_LIST_VIEW[key],
    ).length

export const isDefaultAutomationListView = (view: AutomationListView): boolean =>
    automationListViewChanges(view) === 0

/** The same call the table's Status column makes, so a filter and a row can never disagree. */
const rowStatus = (automation: Automation): AutomationStatus => automationStatus(automation, false)

const matches = (automation: Automation, view: AutomationListView): boolean => {
    if (view.type !== "all" && automation.kind !== view.type) return false
    if (view.status !== "all" && rowStatus(automation) !== view.status) return false
    if (view.agent !== "all" && (automation.agentId ?? "") !== view.agent) return false
    return true
}

/** Name, description and the name of its agent. `term`: trimmed. */
export const matchesAutomationSearch = (
    {name, description}: Automation,
    term: string,
    agentName = "",
): boolean =>
    [name, description, agentName].some((field) => field.toLowerCase().includes(term.toLowerCase()))

const compare = (a: Automation, b: Automation, sort: AutomationSort): number => {
    if (sort === "name") return a.name.localeCompare(b.name, undefined, {sensitivity: "base"})
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
}

const groupOf = (
    automation: Automation,
    grouping: AutomationGrouping,
    agentNames: Map<string, string>,
): {key: string; label: string} => {
    switch (grouping) {
        case "type":
            return {
                key: automation.kind,
                label:
                    automation.kind === "schedule"
                        ? tNow("automations.panel.schedules")
                        : tNow("automations.panel.appTriggers"),
            }
        case "status": {
            const status = rowStatus(automation)
            return {key: status, label: automationStatusLabel(status)}
        }
        case "agent": {
            const id = automation.agentId ?? ""
            const name = agentNames.get(id)?.trim()
            return {
                key: id || "__unbound__",
                label:
                    name ||
                    (id
                        ? tNow("automations.model.unknownAgent")
                        : tNow("automations.model.noAgent")),
            }
        }
        default:
            return {key: "__all__", label: ""}
    }
}

/**
 * The rows the table should draw, already narrowed, ordered, and cut into groups.
 *
 * Groups keep first-appearance order rather than being re-sorted by label: the reader chose the
 * sort, and re-ordering the groups underneath it would put "Working" above "Paused" on a
 * name-sorted list for no reason a reader could name.
 */
export function deriveAutomationList(
    automations: Automation[],
    view: AutomationListView,
    agentNames = new Map<string, string>(),
): AutomationGroup[] {
    const rows = automations.filter((automation) => matches(automation, view))
    rows.sort((a, b) => compare(a, b, view.sort))

    if (view.group === "none") {
        return rows.length ? [{key: "__all__", label: null, automations: rows}] : []
    }

    const groups = new Map<string, AutomationGroup>()
    for (const automation of rows) {
        const {key, label} = groupOf(automation, view.group, agentNames)
        const existing = groups.get(key)
        if (existing) existing.automations.push(automation)
        else groups.set(key, {key, label, automations: [automation]})
    }
    return [...groups.values()]
}
