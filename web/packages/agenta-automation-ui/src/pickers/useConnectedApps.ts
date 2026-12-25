import {useMemo} from "react"

import {
    useTriggerCatalogIntegrations,
    useTriggerConnectionsQuery,
} from "@agenta/entities/gatewayTrigger"

import {connectedApps, type ConnectedApp} from "./connectedApps"

export type ConnectedAppsLoad =
    | {kind: "loading"}
    | {kind: "error"; onRetry: () => void}
    | {kind: "ready"; apps: readonly (ConnectedApp & {logo: string | null})[]}

/** The workspace's connected apps, one per integration, named as the catalog names them. */
export const useConnectedApps = (): ConnectedAppsLoad => {
    const {connections, isLoading, error, refetch} = useTriggerConnectionsQuery()
    const {integrations} = useTriggerCatalogIntegrations()
    return useMemo(() => {
        if (isLoading) return {kind: "loading"}
        if (error) return {kind: "error", onRetry: () => void refetch()}
        const catalog = new Map(integrations.map((integration) => [integration.key, integration]))
        const names = new Map(integrations.map(({key, name}) => [key, name]))
        return {
            kind: "ready",
            apps: connectedApps(connections, names).map((app) => ({
                ...app,
                logo: catalog.get(app.integrationKey)?.logo ?? null,
            })),
        }
    }, [connections, error, integrations, isLoading, refetch])
}
