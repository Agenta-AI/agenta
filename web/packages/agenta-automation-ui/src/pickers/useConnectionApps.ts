import {useCallback, useMemo} from "react"

import {
    useTriggerCatalogIntegrations,
    useTriggerConnectionsQuery,
} from "@agenta/entities/gatewayTrigger"

import {appLabel} from "./connectedApps"

/** The app behind a connection, and whose account it is. */
export interface ConnectionApp {
    integrationKey: string
    label: string
    logo: string | null
    account: string | null
}

export type AppOfConnection = (connectionId: string | null) => ConnectionApp | null

/** Reads the integrations catalog: mount it only where an app trigger shows. */
export const useConnectionApps = (): AppOfConnection => {
    const {connections} = useTriggerConnectionsQuery()
    const {integrations} = useTriggerCatalogIntegrations()
    const connectionById = useMemo(
        () => new Map(connections.map((connection) => [connection.id, connection])),
        [connections],
    )
    const integrationByKey = useMemo(
        () => new Map(integrations.map((integration) => [integration.key, integration])),
        [integrations],
    )
    return useCallback(
        (connectionId) => {
            const connection = connectionId ? connectionById.get(connectionId) : undefined
            if (!connection) return null
            const integration = integrationByKey.get(connection.integration_key)
            return {
                integrationKey: connection.integration_key,
                label: appLabel(connection, integration?.name),
                logo: integration?.logo ?? null,
                account: connection.name || connection.slug || null,
            }
        },
        [connectionById, integrationByKey],
    )
}
