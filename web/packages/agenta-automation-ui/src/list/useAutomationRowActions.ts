import {useMemo} from "react"

import {useTriggerSchedule, useTriggerSubscription} from "@agenta/entities/gatewayTrigger"
import {createT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"

import type {Automation} from "../automationModel"
import {useToastedAction} from "../useToastedAction"

const tNow = createT(automationsPanelCatalog)
const tEditor = createT(automationsEditorCatalog)

export interface AutomationRowActions {
    /** The list changes at once and rolls back when the server refuses. True when it landed. */
    setActive: (automation: Automation, next: boolean) => Promise<boolean>
    refresh: (automation: Automation) => Promise<boolean>
    revoke: (automation: Automation) => Promise<boolean>
    /** Rejects on failure: the dialog that asked says so. */
    remove: (automation: Automation) => Promise<void>
}

/** What a person can do to a saved automation from anywhere it shows, with its toasts. */
export const useAutomationRowActions = (): AutomationRowActions => {
    const {setActive: setScheduleActive, remove: removeSchedule} = useTriggerSchedule()
    const {
        setActive: setSubscriptionActive,
        remove: removeSubscription,
        refresh,
        revoke,
    } = useTriggerSubscription()
    const act = useToastedAction()
    return useMemo<AutomationRowActions>(
        () => ({
            setActive: ({id, kind}, next) =>
                act(
                    () =>
                        kind === "schedule"
                            ? setScheduleActive(id, next)
                            : setSubscriptionActive(id, next),
                    {
                        id: `automation-${id}`,
                        done: tEditor(
                            next
                                ? "automations.editor.switchedOn"
                                : "automations.editor.switchedOff",
                        ),
                        failed: tEditor("automations.editor.changeFailed"),
                    },
                ),
            refresh: ({id}) =>
                act(() => refresh(id), {
                    id: `automation-${id}`,
                    done: tNow("automations.panel.refreshed"),
                    failed: tNow("automations.panel.refreshFailed"),
                }),
            revoke: ({id}) =>
                act(() => revoke(id), {
                    id: `automation-${id}`,
                    done: tNow("automations.panel.revoked"),
                    failed: tNow("automations.panel.revokeFailed"),
                }),
            remove: ({id, kind}) =>
                kind === "schedule" ? removeSchedule(id) : removeSubscription(id),
        }),
        [
            act,
            refresh,
            removeSchedule,
            removeSubscription,
            revoke,
            setScheduleActive,
            setSubscriptionActive,
        ],
    )
}
