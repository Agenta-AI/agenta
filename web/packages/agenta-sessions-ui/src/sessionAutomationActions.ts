import type {SessionRowVm} from "@agenta/sessions/row"

import {
    isSessionAutomationAction,
    OPEN_SESSION_AUTOMATION_ACTION,
    sessionAutomationMenuEntries,
    VIEW_SESSION_DELIVERY_ACTION,
} from "./automationMenu"

export interface SessionAutomationOpeners {
    openAutomation: (automationId: string, row: SessionRowVm) => void
    openDelivery: (deliveryId: string, row: SessionRowVm) => void
}

export function createSessionAutomationActions(
    canViewTriggers: boolean,
    openers: SessionAutomationOpeners,
) {
    return {
        menuItems: (row: SessionRowVm) => sessionAutomationMenuEntries(row, canViewTriggers),
        onSelect: (row: SessionRowVm, key: string): boolean => {
            if (!canViewTriggers || !isSessionAutomationAction(key)) return false

            if (key === OPEN_SESSION_AUTOMATION_ACTION && row.automation?.id) {
                openers.openAutomation(row.automation.id, row)
                return true
            }
            if (key === VIEW_SESSION_DELIVERY_ACTION && row.deliveryId) {
                openers.openDelivery(row.deliveryId, row)
                return true
            }
            return false
        },
    }
}
