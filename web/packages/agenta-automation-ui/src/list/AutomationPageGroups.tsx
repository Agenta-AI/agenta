import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {GroupLabel, PART, type GroupLabelAction} from "@agenta/ui/composed"
import {useListTableFits} from "@agenta/ui/list-table"
import {useIsPanePhone, type PaneLoad} from "@agenta/ui/pane"
import {cn, SkeletonBlock} from "@agenta/ui/ui"

import {
    deriveAutomationList,
    matchesAutomationSearch,
    type AutomationListView,
} from "../automationListView"
import type {Automation, AutomationKind} from "../automationModel"

import {AutomationCards} from "./AutomationCards"
import {AutomationGroup, failedLoad, type AutomationGroupLabel} from "./AutomationGroup"
import type {AutomationListLoad} from "./AutomationList"
import {AutomationNoMatch} from "./AutomationNoMatch"
import type {AutomationRowHost} from "./AutomationRow"

/** Narrower than this, the last run goes to the second line. */
export const LAST_RUN_MIN_WIDTH = 690

/** What an agent's own page adds to the list: a search, filters, cards, the last run of each row. */
export interface AutomationListPage {
    search: string
    onSearchChange: (next: string) => void
    view: AutomationListView
    onResetFilters: () => void
}

interface Section {
    key: string
    label: AutomationGroupLabel
    failedText?: string
    load: PaneLoad<Automation[]>
}

export const AutomationPageGroups = ({
    load,
    page: {search, onSearchChange, view, onResetFilters},
    host,
    add,
}: {
    load: AutomationListLoad
    page: AutomationListPage
    host: AutomationRowHost
    add: (kind: AutomationKind) => GroupLabelAction | undefined
}) => {
    const t = useT(automationsPanelCatalog, automationsScreensCatalog)
    const phone = useIsPanePhone()
    const {ref, fits} = useListTableFits(LAST_RUN_MIN_WIDTH)
    const pageHost: AutomationRowHost = {
        ...host,
        facts: () => ({agentName: null, lastRun: fits ? "end" : "meta"}),
    }
    const term = search.trim()
    const cards = view.mode === "grid" && !phone

    const kinds: Section[] = [
        {
            key: "schedule",
            label: {children: t("automations.panel.schedules"), action: add("schedule")},
            failedText: t("automations.panel.loadSchedulesFailed"),
            load: load.schedules,
        },
        {
            key: "event",
            label: {children: t("automations.panel.appTriggers"), action: add("event")},
            failedText: t("automations.panel.loadTriggersFailed"),
            load: load.events,
        },
    ].filter(({key}) => view.type === "all" || view.type === key)
    const loading = kinds.some((kind) => kind.load.kind === "loading")
    const failed = kinds.filter((kind) => failedLoad(kind.load))

    const cut = (rows: Automation[], group: AutomationListView["group"]) =>
        deriveAutomationList(
            rows.filter((automation) => matchesAutomationSearch(automation, term)),
            {...view, group},
        )
    const rows = kinds.flatMap((kind) => (kind.load.kind === "ready" ? kind.load.value : []))
    // A card's mark says its kind, so cards need no heading for it.
    const cardGroups = cards ? cut(rows, view.group === "type" ? "none" : view.group) : []

    const sections = ((): Section[] => {
        if (loading) return kinds.map((kind) => ({...kind, load: {kind: "loading"}}))
        if (cards) return failed
        if (view.group === "type")
            return kinds.map((kind) =>
                kind.load.kind === "ready"
                    ? {
                          ...kind,
                          load: {
                              kind: "ready",
                              value: cut(kind.load.value, "none").flatMap(
                                  ({automations}) => automations,
                              ),
                          },
                      }
                    : kind,
            )
        return [
            ...cut(rows, view.group).map(
                ({key, label, automations}): Section => ({
                    key,
                    label: {children: label ?? t("automations.panel.automations")},
                    load: {kind: "ready", value: automations},
                }),
            ),
            ...failed,
        ]
    })()
    const drawn = sections.filter(({load: each}) => each.kind !== "ready" || each.value.length > 0)
    const first = cards ? undefined : drawn[0]
    const nothing = !loading && drawn.length === 0 && cardGroups.length === 0
    // A search or a filter swaps the rows at once; only a row made or deleted folds.
    const foldKey = JSON.stringify([term, view])

    return (
        <div
            ref={ref}
            className={cn(
                "flex min-w-0 flex-col",
                loading ? "gap-5" : cards ? "gap-4" : PART.labelGap,
            )}
        >
            {/* One label for the first group in every state, so the search keeps its focus. */}
            {loading ? (
                <SkeletonBlock className="h-control in-data-[part-size=phone]:h-[var(--phone-field)]" />
            ) : (
                <GroupLabel
                    {...(first?.label ?? {children: t("automations.panel.automations")})}
                    text={first ? undefined : "hidden"}
                    search={{
                        value: search,
                        onChange: onSearchChange,
                        placeholder: t("automations.screens.searchPlaceholder"),
                    }}
                />
            )}
            <div className={cn("flex min-w-0 flex-col", loading ? "gap-5" : "gap-4")}>
                {nothing ? (
                    <AutomationNoMatch
                        term={term}
                        onClearSearch={() => onSearchChange("")}
                        onResetFilters={onResetFilters}
                    />
                ) : null}
                {cards && (loading || cardGroups.length) ? (
                    <AutomationCards groups={cardGroups} host={pageHost} loading={loading} />
                ) : null}
                {cards && loading
                    ? null
                    : sections.map((section) => (
                          <AutomationGroup
                              key={section.key}
                              load={section.load}
                              loadingRows={section.key === "event" ? 1 : 2}
                              label={section.label}
                              labelAbove={!loading && section === first}
                              failedText={section.failedText}
                              foldKey={foldKey}
                              host={pageHost}
                          />
                      ))}
            </div>
        </div>
    )
}
