/**
 * The save rule for the account names of `gateway_connection` entries, the one the SDK applies
 * (`coerce_tool_configs`): an integration with several entries needs an `account` on each.
 */
import {asRecord} from "@agenta/shared/utils"

/**
 * The places in a `tools` list of the `gateway_connection` entries with no `account` beside another
 * entry of their integration. The API refuses such a list, so the author names them before it saves.
 */
export function unnamedGatewayAccounts(tools: unknown): Set<number> {
    if (!Array.isArray(tools)) return new Set()
    const apps = new Map<string, {count: number; unnamed: number[]}>()
    tools.forEach((tool, index) => {
        const entry = asRecord(tool)
        if (entry?.type !== "gateway_connection") return
        const conn = asRecord(entry.connection)
        if (typeof conn?.provider !== "string" || typeof conn.integration !== "string") return
        const key = `${conn.provider}:${conn.integration}`
        const app = apps.get(key) ?? {count: 0, unnamed: []}
        app.count += 1
        if (typeof entry.account !== "string" || !entry.account) app.unnamed.push(index)
        apps.set(key, app)
    })
    return new Set([...apps.values()].flatMap((app) => (app.count > 1 ? app.unnamed : [])))
}
