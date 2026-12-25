import {useMemo} from "react"

import {useTriggerSchedules, useTriggerSubscriptions} from "@agenta/entities/gatewayTrigger"
import {useAgentTriggers} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import type {PaneLoad} from "@agenta/ui/pane"

import {toAutomation, type Automation} from "../automationModel"
import {errorStatus} from "../lib/errorStatus"

import type {AutomationListLoad} from "./AutomationList"

interface TriggerRead {
    isLoading: boolean
    isFetching: boolean
    error: unknown
    refetch: () => unknown
}

const listLoad = (
    {isLoading, isFetching, error, refetch}: TriggerRead,
    automations: Automation[],
    title: string,
): PaneLoad<Automation[]> => {
    // A refresh that failed keeps the rows it has.
    if (automations.length) return {kind: "ready", value: automations}
    if (errorStatus(error) === 403) return {kind: "no-access"}
    if (error) return {kind: "error", title, retrying: isFetching, onRetry: () => void refetch()}
    if (isLoading) return {kind: "loading"}
    return {kind: "ready", value: automations}
}

/** The automations that run the agent of a revision, and the references a new one binds. */
export const useAgentAutomations = (revisionId: string) => {
    const t = useT(automationsPanelCatalog)
    const {scopedSchedules, scopedSubscriptions, defaultReferences} = useAgentTriggers(revisionId)
    const schedulesRead = useTriggerSchedules()
    const subscriptionsRead = useTriggerSubscriptions()
    const schedules = useMemo(
        () => scopedSchedules.map((schedule) => toAutomation(schedule, "schedule")),
        [scopedSchedules],
    )
    const events = useMemo(
        () => scopedSubscriptions.map((subscription) => toAutomation(subscription, "event")),
        [scopedSubscriptions],
    )
    const load: AutomationListLoad = {
        schedules: listLoad(schedulesRead, schedules, t("automations.panel.loadSchedulesFailed")),
        events: listLoad(subscriptionsRead, events, t("automations.panel.loadTriggersFailed")),
    }
    return {load, references: defaultReferences}
}
