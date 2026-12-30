import {useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {
    EmptyBlock,
    GroupLabel,
    ListGroup,
    LoadErrorBanner,
    type GroupLabelAction,
} from "@agenta/ui/composed"
import {useSwapsIn} from "@agenta/ui/hooks"
import {AutomationIcon} from "@agenta/ui/icons"
import {PanePinnedAction, useIsPanePhone, type PaneLoad} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"

import {AutomationDeleteDialog} from "../AutomationDeleteDialog"
import type {Automation, AutomationKind} from "../automationModel"
import {useConnectionApps} from "../pickers/useConnectionApps"

import {
    AutomationFailedRow,
    AutomationGroup,
    failedLoad,
    isRetrying,
    type AutomationGroupLabel,
} from "./AutomationGroup"
import {eventGroups} from "./automationGroups"
import {AutomationPageGroups, type AutomationListPage} from "./AutomationPageGroups"
import type {AutomationRowHost} from "./AutomationRow"
import {useAutomationRowActions} from "./useAutomationRowActions"

/** Schedules and app triggers are two reads: one can fail or wait while the other shows. */
export interface AutomationListLoad {
    schedules: PaneLoad<Automation[]>
    events: PaneLoad<Automation[]>
}

export interface AutomationListProps extends Omit<AutomationRowHost, "actions" | "onDelete"> {
    load: AutomationListLoad
    onAdd: (kind: AutomationKind) => void
    /** Absent in a pane. */
    page?: AutomationListPage
}

const isEmpty = (load: PaneLoad<Automation[]>) => load.kind === "ready" && load.value.length === 0

/** An agent's automations: its schedules, then its app triggers. */
export const AutomationList = ({load, onAdd, page, ...row}: AutomationListProps) => {
    const t = useT(automationsPanelCatalog, automationsScreensCatalog)
    const phone = useIsPanePhone()
    const actions = useAutomationRowActions()
    const [deleting, setDeleting] = useState<Automation | null>(null)
    const host: AutomationRowHost = {...row, actions, onDelete: setDeleting}
    const {schedules, events} = load

    const nothing = isEmpty(schedules) && isEmpty(events)
    // On a phone the button under the list adds, and the "+" when there is no list.
    const add = (kind: AutomationKind): GroupLabelAction | undefined =>
        host.canEdit && (!phone || (nothing && !page))
            ? {
                  kind: "add",
                  label: t("automations.panel.addAutomation"),
                  onSelect: () => onAdd(kind),
              }
            : undefined
    const all = {children: t("automations.panel.automations"), action: add("schedule")}
    const schedulesLabel = {children: t("automations.panel.schedules"), action: add("schedule")}
    const eventsLabel = {children: t("automations.panel.appTriggers"), action: add("event")}
    const schedulesFailed = failedLoad(schedules)
    const eventsFailed = failedLoad(events)
    // The apps are read only with app triggers; the group stays, so its last row can fold.
    const eventsShown = useRef(false)
    if (events.kind === "ready" && events.value.length) eventsShown.current = true

    // Its groups are other components than the skeleton, so they fade in together.
    const eventsSwapIn = useSwapsIn(events.kind === "loading")

    const groups = page ? (
        nothing ? null : (
            <AutomationPageGroups load={load} page={page} host={host} add={add} />
        )
    ) : (
        <>
            <AutomationGroup
                load={schedules}
                label={schedulesLabel}
                failedText={t("automations.panel.loadSchedulesFailed")}
                foldKey="schedules"
                host={host}
            />
            {events.kind !== "ready" ? (
                <AutomationGroup
                    load={events}
                    label={eventsLabel}
                    failedText={t("automations.panel.loadTriggersFailed")}
                    foldKey="events"
                    host={host}
                />
            ) : events.value.length || eventsShown.current ? (
                <div
                    className={cn(
                        "flex min-w-0 flex-col gap-4 empty:hidden",
                        eventsSwapIn && "ag-pane-swap",
                    )}
                >
                    <EventGroups automations={events.value} host={host} label={eventsLabel} />
                </div>
            ) : null}
        </>
    )
    // Without the agent neither list can be read: one line says so.
    const agentFailed =
        schedules.kind === "error" &&
        events.kind === "error" &&
        schedules.onRetry === events.onRetry
            ? schedules
            : null
    const retries = [schedules, events].flatMap((each) =>
        each.kind === "error" ? [each.onRetry] : [],
    )
    const emptyBlock = {
        icon: <AutomationIcon />,
        title: t("automations.panel.noAutomations"),
        description: t("automations.panel.automationsHint"),
    }

    return (
        <>
            {agentFailed ? (
                <LoadErrorBanner
                    text={agentFailed.title}
                    onRetry={agentFailed.onRetry}
                    retrying={agentFailed.retrying}
                />
            ) : schedulesFailed && eventsFailed && page && retries.length ? (
                <LoadErrorBanner
                    text={t("automations.screens.loadFailed")}
                    onRetry={() => retries.forEach((retry) => retry())}
                    retrying={isRetrying([schedules, events])}
                />
            ) : schedulesFailed && eventsFailed ? (
                <ListGroup label={all}>
                    <AutomationFailedRow
                        text={t("automations.screens.loadFailed")}
                        loads={[schedulesFailed, eventsFailed]}
                    />
                </ListGroup>
            ) : (
                groups
            )}
            {!nothing ? null : page ? (
                <EmptyBlock
                    {...emptyBlock}
                    action={
                        host.canEdit && !phone
                            ? {
                                  label: t("automations.screens.newAutomation"),
                                  icon: <Plus />,
                                  tone: "primary",
                                  onSelect: () => onAdd("schedule"),
                              }
                            : undefined
                    }
                />
            ) : (
                <div className="flex min-w-0 flex-col" data-automations-empty="">
                    <GroupLabel {...all} />
                    <EmptyBlock {...emptyBlock} />
                </div>
            )}
            {phone && host.canEdit && (!nothing || page) ? (
                <PanePinnedAction
                    icon={<Plus aria-hidden />}
                    label={t("automations.panel.addAutomation")}
                    onSelect={() => onAdd("schedule")}
                />
            ) : null}
            <AutomationDeleteDialog automation={deleting} onClose={() => setDeleting(null)} />
        </>
    )
}

/** One group, or one per account when an app has two. Its own component: it reads the integrations catalog. */
const EventGroups = ({
    automations,
    host,
    label,
}: {
    automations: Automation[]
    host: AutomationRowHost
    label: AutomationGroupLabel
}) => {
    const appOf = useConnectionApps()
    return eventGroups(automations, appOf).map((group) => (
        <AutomationGroup
            key={group.key}
            load={{kind: "ready", value: group.automations}}
            label={{...label, children: group.label ?? label.children}}
            foldKey={group.key}
            host={host}
        />
    ))
}
