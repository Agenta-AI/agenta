/** What an entry of the agent's lists still misses, so the agent could not use it. */
import {readMcpConnectionSlug} from "@agenta/entities/mcpEndpoint"

import {skillDraftInvalid} from "../skillName"

import {asObj, isEmbedRefSkill} from "./itemDescriptors"

export type ListItemKind = "tool" | "mcp" | "skill"

const MCP_NAME = /^[A-Za-z0-9._-]{1,128}$/

/** Only a function tool has a name of its own; every other tool is named by what it points at. */
const toolIncomplete = (tool: Record<string, unknown>) => {
    const fn = asObj(tool.function)
    return Boolean(fn) && !String(fn?.name ?? "").trim()
}

/** A server needs a usable tool prefix and a connection; the URL is the connection's business. */
const mcpIncomplete = (server: Record<string, unknown>) =>
    !MCP_NAME.test(String(server.name ?? "").trim()) || !readMcpConnectionSlug(server)

export const isIncomplete = (kind: ListItemKind, entry: unknown): boolean => {
    const item = asObj(entry) ?? {}
    switch (kind) {
        case "tool":
            return toolIncomplete(item)
        case "mcp":
            return mcpIncomplete(item)
        case "skill":
            // A reference round-trips as it is; the registry owns its text.
            return !isEmbedRefSkill(item) && skillDraftInvalid(item)
    }
}
