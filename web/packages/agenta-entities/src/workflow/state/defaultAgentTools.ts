import {getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {generateDefaultSlug} from "@agenta/shared/utils"
import {getDefaultStore} from "jotai"

import {createToolConnection, queryToolConnections} from "../../gatewayTool/api"
import {isConnectionActive, isConnectionValid, type ToolConnection} from "../../gatewayTool/core"

/** Zero-auth Composio integrations every new agent starts with, for basic web access. */
export const DEFAULT_AGENT_TOOLS = [
    {key: "composio_search", name: "Composio Search"},
    {key: "browser_tool", name: "Browser Tool"},
] as const

const PROVIDER = "composio"
/** A slow tools service must not hold up agent creation. */
const TIMEOUT_MS = 3000

export const isDefaultAgentTool = (integration: string | null | undefined): boolean =>
    DEFAULT_AGENT_TOOLS.some((tool) => tool.key === integration)

const isUsable = (connection: ToolConnection | null | undefined): connection is ToolConnection =>
    Boolean(
        connection?.slug &&
        connection.integration_key &&
        isConnectionActive(connection) &&
        isConnectionValid(connection),
    )

/**
 * Integrations this page already tried to connect, as `project:integration`. Each one is created
 * at most once per project per page load: a pass that outlived the timeout may act on an old
 * query result, and a create that failed (no permission) would fail again on every new agent.
 */
const attempted = new Set<string>()

async function connectDefaultTools(projectId: string): Promise<ToolConnection[]> {
    const {connections = []} = await queryToolConnections({provider_key: PROVIDER})
    // The tools client sends the current project; after a switch, these results are not ours.
    if (getDefaultStore().get(projectIdAtom) !== projectId) return []
    let created = false
    const resolved = await Promise.all(
        DEFAULT_AGENT_TOOLS.map(async (tool) => {
            const existing = connections.filter((item) => item.integration_key === tool.key)
            // A broken connection the user can see and fix beats a silent duplicate.
            if (existing.length > 0) return existing.find(isUsable)
            const key = `${projectId}:${tool.key}`
            if (attempted.has(key)) return undefined
            attempted.add(key)
            const response = await createToolConnection({
                connection: {
                    slug: generateDefaultSlug(tool.name),
                    name: tool.name,
                    provider_key: PROVIDER,
                    integration_key: tool.key,
                    data: {},
                },
            }).catch(() => undefined)
            if (response) created = true
            return response?.connection
        }),
    )
    if (created) void getHostQueryClient().invalidateQueries({queryKey: ["tools", "connections"]})
    return resolved.filter(isUsable)
}

const inflight = new Map<string, Promise<ToolConnection[]>>()

/**
 * The project's usable connection for each default tool, connecting the ones it does not have yet.
 * Never rejects; resolves to what it found within the timeout.
 */
export function ensureDefaultToolConnections(projectId: string): Promise<ToolConnection[]> {
    const running = inflight.get(projectId)
    if (running) return running
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ToolConnection[]>((resolve) => {
        timer = setTimeout(() => resolve([]), TIMEOUT_MS)
    })
    // The timeout bounds the shared call itself, so a hung request never sticks for later mints.
    const call = Promise.race([connectDefaultTools(projectId).catch(() => []), timeout]).finally(
        () => {
            clearTimeout(timer)
            inflight.delete(projectId)
        },
    )
    inflight.set(projectId, call)
    return call
}

/** The agent config with each default tool's connection added, unless it already has one. */
export function withDefaultAgentTools(
    agent: Record<string, unknown>,
    connections: readonly ToolConnection[],
): Record<string, unknown> {
    const tools = Array.isArray(agent.tools) ? [...agent.tools] : []
    const present = new Set(
        tools.flatMap((tool) => {
            const entry = tool as {type?: unknown; connection?: {integration?: unknown}} | null
            const integration = entry?.connection?.integration
            return entry?.type === "gateway_connection" && typeof integration === "string"
                ? [integration]
                : []
        }),
    )
    for (const connection of connections) {
        const integration = connection.integration_key
        if (!integration || !isDefaultAgentTool(integration) || present.has(integration)) continue
        present.add(integration)
        tools.push({
            type: "gateway_connection",
            connection: {provider: PROVIDER, integration, slug: connection.slug},
            policy: {permissions: {default: "allow", tools: {}}},
        })
    }
    return {...agent, tools}
}
