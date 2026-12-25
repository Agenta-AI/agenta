import {useMemo} from "react"

import {
    useTriggerCatalogIntegrations,
    useTriggerConnectionsQuery,
} from "@agenta/entities/gatewayTrigger"

import {connectedApps, type ConnectedApp} from "./connectedApps"

export type ConnectedAppsLoad =
    | {kind: "loading"}
    | {kind: "error"; onRetry: () => void; retrying: boolean}
    | {kind: "ready"; apps: readonly (ConnectedApp & {logo: string | null})[]}

/** The workspace's connected apps, one per integration, named as the catalog names them. */
export const useConnectedApps = (): ConnectedAppsLoad => {
    const {connections, isLoading, failed, retrying, refetch} = useTriggerConnectionsQuery()
    const {integrations} = useTriggerCatalogIntegrations()
    return useMemo(() => {
        if (failed) return {kind: "error", onRetry: () => void refetch(), retrying}
        if (isLoading) return {kind: "loading"}
        const catalog = new Map(integrations.map((integration) => [integration.key, integration]))
        const names = new Map(integrations.map(({key, name}) => [key, name]))
        return {
            kind: "ready",
            apps: connectedApps(connections, names).map((app) => ({
                ...app,
                logo: catalog.get(app.integrationKey)?.logo ?? null,
            })),
        }
    }, [connections, failed, integrations, isLoading, refetch, retrying])
}
