import {useMemo} from "react"

import {useTriggerSchedules, useTriggerSubscriptions} from "@agenta/entities/gatewayTrigger"
import {useAgentTriggers} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {errorStatus} from "@agenta/shared/utils"
import type {PaneLoad} from "@agenta/ui/pane"

import {toAutomation, type Automation} from "../automationModel"

import type {AutomationListLoad} from "./AutomationList"

interface TriggerRead {
    isLoading: boolean
    failed: boolean
    retrying: boolean
    error: unknown
    refetch: () => unknown
}

const listLoad = (
    {isLoading, failed, retrying, error, refetch}: TriggerRead,
    automations: Automation[],
    title: string,
): PaneLoad<Automation[]> => {
    // A refresh that failed keeps the rows it has.
    if (automations.length) return {kind: "ready", value: automations}
    if (errorStatus(error) === 403) return {kind: "no-access"}
    if (failed) return {kind: "error", title, retrying, onRetry: () => void refetch()}
    if (isLoading) return {kind: "loading"}
    return {kind: "ready", value: automations}
}

/** The agent's revision did not load. */
export interface AgentReadFailure {
    onRetry: () => void
    retrying: boolean
}

/** The automations that run the agent of a revision (null: it still loads), and the references a new one binds. */
export const useAgentAutomations = (
    revisionId: string | null,
    /** Without the agent neither list can be read. */
    agentFailure: AgentReadFailure | null = null,
) => {
    const t = useT(automationsPanelCatalog, automationsEditorCatalog)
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
    const noAgent: PaneLoad<Automation[]> = agentFailure
        ? {kind: "error", title: t("automations.editor.errAgentLoadFailed"), ...agentFailure}
        : {kind: "loading"}
    // Its triggers are found by the agent's own id, which comes with the revision.
    const load: AutomationListLoad =
        !revisionId || !defaultReferences.application
            ? {schedules: noAgent, events: noAgent}
            : {
                  schedules: listLoad(
                      schedulesRead,
                      schedules,
                      t("automations.panel.loadSchedulesFailed"),
                  ),
                  events: listLoad(
                      subscriptionsRead,
                      events,
                      t("automations.panel.loadTriggersFailed"),
                  ),
              }
    return {load, references: defaultReferences}
}
