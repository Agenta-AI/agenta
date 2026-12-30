import {useState} from "react"

import {useTriggerConnectionsQuery, type TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {useRefreshToolConnection} from "@agenta/entity-ui/gatewayTool"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {Banner} from "@agenta/ui/composed"

import type {Automation} from "./automationModel"
import {useConnectionApps} from "./pickers/useConnectionApps"
import {runNeedsReconnect} from "./runModel"

/**
 * "The last run failed", only where one click can fix it: the app's connection was refused. Any
 * other failure is the badge on the last run.
 */
export const AutomationFailureBanner = ({
    automation,
    lastRun,
}: {
    automation: Automation
    lastRun: TriggerDelivery | undefined
}) =>
    automation.connectionId && lastRun && runNeedsReconnect(lastRun) ? (
        <ReconnectBanner connectionId={automation.connectionId} />
    ) : null

/** Mounted only for the failure: it reads the integrations catalog. */
const ReconnectBanner = ({connectionId}: {connectionId: string}) => {
    const t = useT(automationsEditorCatalog)
    const app = useConnectionApps()(connectionId)
    const {connections} = useTriggerConnectionsQuery()
    const reconnect = useRefreshToolConnection()
    const [busy, setBusy] = useState(false)
    const connection = connections.find(({id}) => id === connectionId)
    if (!app || !connection) return null
    return (
        <Banner
            tone="destructive"
            actions={[
                {
                    label: t("automations.editor.reconnectApp", {app: app.label}),
                    busy,
                    onSelect: () => {
                        setBusy(true)
                        void reconnect(connection).finally(() => setBusy(false))
                    },
                },
            ]}
        >
            {t("automations.editor.lastRunFailed")}
        </Banner>
    )
}
