import {useCallback} from "react"

import {eventName, getScheduleMessagePreview} from "@agenta/entities/gatewayTrigger"
import {createT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {simulatedAgentRunAtomFamily} from "@agenta/shared/state"
import {usePaneToast} from "@agenta/ui/pane"
import {useSetAtom} from "jotai"

import {automationInputsFields, type Automation} from "../automationModel"

const tNow = createT(automationsPanelCatalog)

const asJson = (inputs: Record<string, unknown>) =>
    `\`\`\`json\n${JSON.stringify(inputs, null, 2)}\n\`\`\``

/** What the agent gets: the message, or the raw inputs under a line that names the run. */
const runText = (label: string, inputs: Record<string, unknown>) => {
    const message = getScheduleMessagePreview(inputs)
    return message.trim() ? message : `[${label}]\n${asJson(inputs)}`
}

export const scheduleRunText = (automation: Automation): string => {
    const name = automation.raw.name?.trim() || "Scheduled run"
    const cron = automation.cron ? ` (${automation.cron})` : ""
    return runText(`Scheduled run · ${name}${cron}`, automationInputsFields(automation))
}

export const eventRunText = (
    label: string,
    eventKey: string | null,
    payload: Record<string, unknown>,
): string => runText(`Triggered by ${label}${eventKey ? ` · ${eventName(eventKey)}` : ""}`, payload)

/** Sends a run to the open playground of this agent: its first turn in a new session. */
export const usePlaygroundRun = (revisionId: string | null): ((text: string) => void) => {
    const setPendingRun = useSetAtom(simulatedAgentRunAtomFamily(revisionId ?? ""))
    const toast = usePaneToast()
    return useCallback(
        (text) => {
            if (!revisionId) {
                toast.show({kind: "info", text: tNow("automations.panel.openInPlayground")})
                return
            }
            setPendingRun({text, nonce: Date.now(), newSession: true})
            toast.show({kind: "success", text: tNow("automations.panel.runStarted")})
        },
        [revisionId, setPendingRun, toast],
    )
}
