import {useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {
    EmptyBlock,
    EmptyRow,
    GroupLabel,
    ListGroup,
    ListRowSkeleton,
    type GroupLabelAction,
    type GroupLabelProps,
} from "@agenta/ui/composed"
import {useIsPanePhone, type PaneLoad} from "@agenta/ui/pane"
import {PhonePrimaryAction} from "@agenta/ui/phone"
import {Lightning, LockSimple, Plus} from "@phosphor-icons/react"

import {AutomationDeleteDialog} from "../AutomationDeleteDialog"
import type {Automation, AutomationKind} from "../automationModel"
import {LoadErrorRow} from "../LoadErrorRow"
import {useConnectionApps} from "../pickers/useConnectionApps"

import {eventGroups} from "./automationGroups"
import {AutomationRow, type AutomationRowHost} from "./AutomationRow"
import {useAutomationRowActions} from "./useAutomationRowActions"

/** Schedules and app triggers are two reads: one can fail or wait while the other shows. */
export interface AutomationListLoad {
    schedules: PaneLoad<Automation[]>
    events: PaneLoad<Automation[]>
}

export interface AutomationListProps extends Omit<AutomationRowHost, "actions" | "onDelete"> {
    load: AutomationListLoad
    onAdd: (kind: AutomationKind) => void
}

const isEmpty = (load: PaneLoad<Automation[]>) => load.kind === "ready" && load.value.length === 0
const failed = (load: PaneLoad<Automation[]>) =>
    load.kind === "error" || load.kind === "no-access" ? load : null

/** An agent's automations: its schedules, then its app triggers. */
export const AutomationList = ({load, onAdd, ...row}: AutomationListProps) => {
    const t = useT(automationsPanelCatalog, automationsScreensCatalog)
    const phone = useIsPanePhone()
    const actions = useAutomationRowActions()
    const [deleting, setDeleting] = useState<Automation | null>(null)
    const host: AutomationRowHost = {...row, actions, onDelete: setDeleting}
    const {schedules, events} = load

    // On a phone the button at the bottom adds; a viewer adds nothing.
    const add = (kind: AutomationKind): GroupLabelAction | undefined =>
        host.canEdit && !phone
            ? {
                  kind: "add",
                  label: t("automations.panel.addAutomation"),
                  onSelect: () => onAdd(kind),
              }
            : undefined
    const all = {children: t("automations.panel.automations"), action: add("schedule")}
    const schedulesLabel = {children: t("automations.panel.schedules"), action: add("schedule")}
    const eventsLabel = {children: t("automations.panel.appTriggers"), action: add("event")}
    const schedulesFailed = failed(schedules)
    const eventsFailed = failed(events)
    // The apps are read only with app triggers; the group stays, so its last row can fold.
    const eventsShown = useRef(false)
    if (events.kind === "ready" && events.value.length) eventsShown.current = true

    return (
        <>
            {schedulesFailed && eventsFailed ? (
                <ListGroup label={all}>
                    <FailedRow
                        text={t("automations.screens.loadFailed")}
                        loads={[schedulesFailed, eventsFailed]}
                    />
                </ListGroup>
            ) : (
                <>
                    <KindGroup
                        load={schedules}
                        label={schedulesLabel}
                        failedText={t("automations.panel.loadSchedulesFailed")}
                    >
                        {(automations) => (
                            <ListGroup lines={2} label={schedulesLabel} foldKey="schedules">
                                {automations.map((automation, index) => (
                                    <AutomationRow
                                        key={automation.id || index}
                                        automation={automation}
                                        host={host}
                                    />
                                ))}
                            </ListGroup>
                        )}
                    </KindGroup>
                    <KindGroup
                        load={events}
                        label={eventsLabel}
                        failedText={t("automations.panel.loadTriggersFailed")}
                    >
                        {(automations) =>
                            automations.length || eventsShown.current ? (
                                <EventGroups
                                    automations={automations}
                                    host={host}
                                    label={eventsLabel}
                                />
                            ) : null
                        }
                    </KindGroup>
                </>
            )}
            {isEmpty(schedules) && isEmpty(events) ? (
                <div className="flex min-w-0 flex-col" data-automations-empty="">
                    <GroupLabel {...all} />
                    <EmptyBlock
                        icon={<Lightning />}
                        title={t("automations.panel.noAutomations")}
                        description={t("automations.panel.automationsHint")}
                    />
                </div>
            ) : null}
            {phone && host.canEdit ? (
                <PhonePrimaryAction
                    className="-mx-3 -mb-3"
                    icon={<Plus aria-hidden />}
                    onClick={() => onAdd("schedule")}
                >
                    {t("automations.panel.addAutomation")}
                </PhonePrimaryAction>
            ) : null}
            <AutomationDeleteDialog automation={deleting} onClose={() => setDeleting(null)} />
        </>
    )
}

type KindLabel = Pick<GroupLabelProps, "children" | "action">
type FailedLoad = Exclude<ReturnType<typeof failed>, null>

/** Why rows are not there: a read that failed, with Retry, or no access to any of them. */
const FailedRow = ({text, loads}: {text: string; loads: FailedLoad[]}) => {
    const t = useT(paneCatalog)
    const retries = loads.flatMap((load) => (load.kind === "error" ? [load.onRetry] : []))
    return retries.length ? (
        <LoadErrorRow text={text} onRetry={() => retries.forEach((retry) => retry())} />
    ) : (
        <EmptyRow icon={<LockSimple />}>{t("ui.pane.noAccess")}</EmptyRow>
    )
}

const KindGroup = ({
    load,
    label,
    failedText,
    children,
}: {
    load: PaneLoad<Automation[]>
    label: KindLabel
    failedText: string
    children: (automations: Automation[]) => ReactNode
}) => {
    const t = useT(automationsPanelCatalog)
    switch (load.kind) {
        case "loading":
            return (
                <div role="status" aria-busy aria-label={t("automations.panel.loading")}>
                    <ListGroup lines={2} label={label}>
                        <ListRowSkeleton lines={2} />
                        <ListRowSkeleton lines={2} index={1} />
                    </ListGroup>
                </div>
            )
        case "error":
        case "no-access":
            return (
                <ListGroup label={label}>
                    <FailedRow text={failedText} loads={[load]} />
                </ListGroup>
            )
        case "ready":
            // With no rows the group draws nothing, once its last one has folded.
            return children(load.value)
    }
}

/** Its own component: it reads the integrations catalog. */
const EventGroups = ({
    automations,
    host,
    label,
}: {
    automations: Automation[]
    host: AutomationRowHost
    label: KindLabel
}) => {
    const appOf = useConnectionApps()
    return eventGroups(automations, appOf).map((group) => (
        <ListGroup
            key={group.key}
            lines={2}
            label={{...label, children: group.label ?? label.children}}
            foldKey={group.key}
        >
            {group.automations.map((automation, index) => (
                <AutomationRow key={automation.id || index} automation={automation} host={host} />
            ))}
        </ListGroup>
    ))
}
