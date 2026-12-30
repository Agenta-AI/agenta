/** The connections of a catalog list, and which of them an agent uses. */
import {
    isConnectionActive,
    isConnectionValid,
    type ToolConnection,
} from "@agenta/entities/gatewayTool"

import type {IntegrationRow} from "../toolUtils"

/** One connection, with the provider and integration it belongs to. */
export interface ConnectedEntry {
    integrationKey: string
    provider: string
    connection: ToolConnection
}

/** The identity of an integration row is the PAIR; the integration alone merges two providers. */
export const groupKey = (provider: string, integration: string): string =>
    `${provider}:${integration}`

/** One entry per connection; an app's connections stay next to each other. */
export function connectionEntries(connections: readonly ToolConnection[]): ConnectedEntry[] {
    const byApp = new Map<string, ConnectedEntry[]>()
    for (const connection of connections) {
        if (!connection.integration_key || !connection.slug) continue
        const provider = connection.provider_key ?? "composio"
        const key = groupKey(provider, connection.integration_key)
        const entries = byApp.get(key) ?? []
        entries.push({integrationKey: connection.integration_key, provider, connection})
        byApp.set(key, entries)
    }
    return [...byApp.values()].flat()
}

export type ConnectionAttention = "inactive" | "pending"

/** What stops a connection from working; null when it works. */
export const attentionOf = (connection: ToolConnection): ConnectionAttention | null => {
    if (!isConnectionActive(connection)) return "inactive"
    return isConnectionValid(connection) ? null : "pending"
}

/** The row of the integration's entries that uses this connection, or a legacy row naming it. */
export const rowUsingConnection = (
    rows: readonly IntegrationRow[],
    slug: string,
): IntegrationRow | undefined =>
    rows.find((row) =>
        row.entry
            ? row.entry.connection === slug
            : !row.legacyConnections.length || row.legacyConnections.includes(slug),
    )
