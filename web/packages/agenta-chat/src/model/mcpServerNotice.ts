/**
 * An MCP server that did not join the run, as something the reader of the chat can act on.
 *
 * The runner emits `mcp_server_failed` when a configured server fails its handshake, and the SDK
 * projects it to the browser as a `data-mcp-server-failed` part. A disconnected OAuth connection
 * refuses that handshake with the remedy attached: `detail.code` is `auth_required` and
 * `detail.details.requirement.connect` names the endpoint that reconnects it.
 */
import {gatewayRefusalCode} from "@agenta/entities/mcpEndpoint/refusal"
import type {UIMessage} from "ai"

/**
 * The part the SDK projects an MCP server's failed handshake to the browser as.
 *
 * Named once here, beside the reader, because three separate rules decide what counts as
 * content, and a turn whose only part is this one is not an empty turn: it carries the sentence
 * saying why the server did not join, and the action that fixes it.
 */
export const MCP_SERVER_NOTICE_PART = "data-mcp-server-failed"

/** The failure class a disconnected connection refuses its handshake with. */
export const MCP_AUTH_REQUIRED_CODE = "auth_required"

/** Each person uses their own sign-in here, and the person of the run has none. */
const MCP_SIGN_IN_MISSING_CODE = "sign_in_missing"

export interface McpServerNotice {
    /** The server as the agent's configuration names it (`mock-mcp`). */
    serverName: string
    /** The slug the refusal's target names, which resolves to the endpoint row. */
    slug: string | null
    /** A sign-in is what fixes this server. */
    needsAuthorization: boolean
    /** The missing sign-in is the person's own, not the project's. */
    needsOwnSignIn: boolean
}

const readString = (value: unknown): string | null =>
    typeof value === "string" && value.trim() ? value : null

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null

/** `custom/<slug>` → `<slug>`. A target with no namespace half is already the slug. */
export const slugFromMcpTarget = (target: string | null): string | null => {
    if (!target) return null
    const cut = target.lastIndexOf("/")
    const slug = cut >= 0 ? target.slice(cut + 1) : target
    return slug.trim() ? slug : null
}

/** Read one `data-mcp-server-failed` payload. Returns `null` for anything that is not one. */
export const readMcpServerNotice = (data: unknown): McpServerNotice | null => {
    const record = asRecord(data)
    const serverName = readString(record?.serverName)
    if (!serverName) return null

    const detail = asRecord(record?.detail)
    // The same shape the reader already knows, so a refusal reads identically here and in the
    // connect dialog. It strips the code marker and appends `next_step` when one is named.
    const shaped = {response: {data: {detail}}}
    const code = detail ? gatewayRefusalCode(shaped) : null

    const details = asRecord(detail?.details)
    const requirement = asRecord(details?.requirement)
    const needsOwnSignIn = code === MCP_SIGN_IN_MISSING_CODE

    return {
        serverName,
        slug: slugFromMcpTarget(readString(requirement?.target) ?? readString(details?.target)),
        needsAuthorization:
            needsOwnSignIn ||
            code === MCP_AUTH_REQUIRED_CODE ||
            readString(requirement?.state) === "needs_auth",
        needsOwnSignIn,
    }
}

/**
 * Does this part carry a notice the chat will actually show?
 *
 * The type alone does not say so: `readMcpServerNotice` refuses a payload with no server name,
 * and every renderer goes through it. A rule that counts the part by type instead lets such a
 * part answer for the turn and then draw nothing, leaving a silent bubble where "no response"
 * belonged.
 */
export const isReadableMcpServerNoticePart = (part: {type: string}): boolean =>
    part.type === MCP_SERVER_NOTICE_PART &&
    readMcpServerNotice((part as {data?: unknown}).data) !== null

/** Every server notice a turn carries, in the order the run emitted them. */
export const mcpServerNotices = (parts: UIMessage["parts"]): McpServerNotice[] => {
    const notices: McpServerNotice[] = []
    for (const part of parts) {
        if (part.type !== MCP_SERVER_NOTICE_PART) continue
        const notice = readMcpServerNotice((part as {data?: unknown}).data)
        if (notice) notices.push(notice)
    }
    return notices
}

/**
 * The server half of an MCP tool's wire name, or `null` when the name is not one.
 *
 * Every harness spells this differently — Claude sends `mcp__mock-mcp__echo`, Codex sends
 * `mcp.mock-mcp.echo` — and both are the same configured server. Matching on the punctuation is
 * how the server name gets lost, so the separator is chosen from the prefix and the segments are
 * read positionally (OR80 makes the same argument for the runner's permission lookup).
 */
export const mcpToolServerName = (wireName: string): string | null => {
    const separator = wireName.startsWith("mcp__") ? "__" : wireName.startsWith("mcp.") ? "." : null
    if (!separator) return null
    const segments = wireName.split(separator).filter(Boolean)
    return segments.length >= 3 ? segments[1] : null
}

/**
 * Is this tool's failure already accounted for by a notice in the same turn?
 *
 * Only for a server the turn says needs authorizing. The tool "failed" because the server was
 * never in the run, so leaving the red card beside the notice puts two explanations on screen and
 * makes the wrong one louder.
 */
export const isExplainedByMcpNotice = (
    toolWireName: string,
    notices: readonly McpServerNotice[],
): boolean => {
    const server = mcpToolServerName(toolWireName)
    if (!server) return false
    return notices.some((notice) => notice.needsAuthorization && notice.serverName === server)
}
