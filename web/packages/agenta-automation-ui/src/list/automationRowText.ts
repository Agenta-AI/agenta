import {describeSchedule, eventName, nextCronRuns} from "@agenta/entities/gatewayTrigger"
import {scheduleTextNow} from "@agenta/entity-ui/gatewayTrigger"
import {createT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"

import type {Automation} from "../automationModel"

const tNow = createT(automationsPanelCatalog)

export interface AutomationRowText {
    title: string
    meta: string | undefined
}

/** "next in 14h": the coarse time until the next UTC fire. */
const countdown = (cron: string): string | null => {
    const [next] = nextCronRuns(cron, 1)
    if (!next) return null
    const minutes = Math.floor((next.getTime() - Date.now()) / 60_000)
    if (minutes <= 0) return null
    if (minutes < 60) return tNow("automations.panel.nextInMinutes", {value: minutes})
    // Floor, not round: 90 minutes is "next in 1h", never "2h".
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return tNow("automations.panel.nextInHours", {value: hours})
    return tNow("automations.panel.nextInDays", {value: Math.floor(hours / 24)})
}

/** A row of the agent's list: its name, and when it runs or what it waits for. */
export const automationRowText = (
    automation: Automation,
    account: string | null = null,
): AutomationRowText => {
    const name = automation.raw.name?.trim()
    if (automation.kind === "event") {
        const event = eventName(automation.eventKey)
        return {
            title: name || event || tNow("automations.panel.untitledSubscription"),
            meta: name
                ? event || undefined
                : account ||
                  automation.description ||
                  (event ? undefined : tNow("automations.panel.noEvent")),
        }
    }
    const title = name || tNow("automations.panel.untitledSchedule")
    const {cron} = automation
    if (!cron) return {title, meta: tNow("automations.panel.noScheduleSet")}
    const next = automation.isActive ? countdown(cron) : null
    return {
        title,
        meta: [describeSchedule(cron, scheduleTextNow()), next].filter(Boolean).join(" · "),
    }
}
