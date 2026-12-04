/**
 * The save rule for the account names of `gateway_connection` entries, the one the SDK applies
 * (`coerce_tool_configs`): an integration with several entries needs an `account` on each.
 */
import {asRecord} from "@agenta/shared/utils"

/**
 * Whether a `tools` list holds a `gateway_connection` entry with no `account` beside another entry
 * of its integration. The API refuses such a list, so the author names the entry before it saves.
 */
export function hasUnnamedGatewayAccount(tools: unknown): boolean {
    if (!Array.isArray(tools)) return false
    const entries = new Map<string, {count: number; unnamed: boolean}>()
    for (const tool of tools) {
        const entry = asRecord(tool)
        if (entry?.type !== "gateway_connection") continue
        const conn = asRecord(entry.connection)
        if (typeof conn?.provider !== "string" || typeof conn.integration !== "string") continue
        const key = `${conn.provider}:${conn.integration}`
        const seen = entries.get(key) ?? {count: 0, unnamed: false}
        seen.count += 1
        if (typeof entry.account !== "string" || !entry.account) seen.unnamed = true
        entries.set(key, seen)
    }
    return [...entries.values()].some((seen) => seen.count > 1 && seen.unnamed)
}
