/**
 * Gateway-tool domain types.
 *
 * All wire shapes are taken directly from the Fern-generated client
 * (`@agentaai/api-client`) so that this package never drifts from the
 * backend OpenAPI definition. We re-export them under their Fern names so
 * downstream consumers can import everything from one place
 * (`@agenta/entities/gatewayTool`) without reaching into the api-client.
 *
 * Small helpers (`isConnectionActive`, `isConnectionValid`, ...) bridge the
 * gap between Fern's loosely-typed `ToolConnection.flags`
 * (`Record<string, LabelJsonOutput | null>`) and the boolean values the
 * backend actually puts in it.
 */

import type {AgentaApi} from "@agentaai/api-client"
import {z} from "zod"

// ---------------------------------------------------------------------------
// Catalog browse
// ---------------------------------------------------------------------------

export type ToolCatalogProvider = AgentaApi.ToolCatalogProvider
export type ToolCatalogProviderDetails = AgentaApi.ToolCatalogProviderDetails
export type ToolCatalogProviderResponse = AgentaApi.ToolCatalogProviderResponse
export type ToolCatalogProvidersResponse = AgentaApi.ToolCatalogProvidersResponse

export type ToolAuthScheme = AgentaApi.ToolAuthScheme
export type ToolProviderKind = AgentaApi.ToolProviderKind

export type ToolCatalogIntegration = AgentaApi.ToolCatalogIntegration
export type ToolCatalogIntegrationDetails = AgentaApi.ToolCatalogIntegrationDetails
export type ToolCatalogIntegrationResponse = AgentaApi.ToolCatalogIntegrationResponse
export type ToolCatalogIntegrationsResponse = AgentaApi.ToolCatalogIntegrationsResponse

export type ToolCatalogAction = AgentaApi.ToolCatalogAction
export type ToolCatalogActionDetails = AgentaApi.ToolCatalogActionDetails
export type ToolCatalogActionResponse = AgentaApi.ToolCatalogActionResponse
export type ToolCatalogActionsResponse = AgentaApi.ToolCatalogActionsResponse

// Categories are a new catalog endpoint not yet in the Fern client, so — unlike every
// other call in this domain — nothing types its wire shape at the boundary. The zod
// schema below is that missing drift check; `fetchToolCategories` validates against it.
// `.passthrough()` tolerates backend `extra="allow"` fields; defaults keep a malformed
// payload from crashing the drawer (spec §7: a categories failure must not break browse).
export const toolCatalogCategorySchema = z
    .object({
        id: z.string(),
        name: z.string(),
    })
    .passthrough()

export const toolCatalogCategoriesResponseSchema = z
    .object({
        count: z.number().optional().default(0),
        categories: z.array(toolCatalogCategorySchema).optional().default([]),
    })
    .passthrough()

export type ToolCatalogCategory = z.infer<typeof toolCatalogCategorySchema>
export type ToolCatalogCategoriesResponse = z.infer<typeof toolCatalogCategoriesResponseSchema>

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

export type ToolConnection = AgentaApi.ToolConnection
export type ToolConnectionCreate = AgentaApi.ToolConnectionCreate
export type ToolConnectionCreateData = AgentaApi.ToolConnectionCreateData
export type ToolConnectionResponse = AgentaApi.ToolConnectionResponse
export type ToolConnectionsResponse = AgentaApi.ToolConnectionsResponse
export type ToolConnectionStatus = AgentaApi.ToolConnectionStatus

// Gateway connection entry (the saved agent-configuration shape)
export type GatewayConnectionToolConfig = AgentaApi.GatewayConnectionToolConfig
export type GatewayConnectionRef = AgentaApi.GatewayConnectionRef
export type GatewayConnectionPolicy = AgentaApi.GatewayConnectionPolicy
export type GatewayPermissions = AgentaApi.GatewayPermissions
/** The policy values, sourced from the wire so a new one cannot appear without a compile error.
 *
 *  `NonNullable` because the wire field is optional: the SDK model defaults it to `"inherit"`, so
 *  an absent `default` means inherit rather than "no value". This type names the values
 *  themselves, and absence is resolved where the wire shape is parsed, not carried around in it. */
export type GatewayPermission = NonNullable<AgentaApi.GatewayPermissions["default"]>

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

export type ToolCall = AgentaApi.ToolCall
export type ToolCallData = AgentaApi.ToolCallData
export type ToolCallFunction = AgentaApi.ToolCallFunction
export type ToolCallResponse = AgentaApi.ToolCallResponse
export type ToolResult = AgentaApi.ToolResult
export type ToolResultData = AgentaApi.ToolResultData
export type Status = AgentaApi.Status

export type ToolConnectionCreatePayloadData = ToolConnectionCreateData

export interface ToolConnectionCreatePayload {
    connection: Omit<ToolConnectionCreate, "data"> & {
        data?: ToolConnectionCreatePayloadData | null
    }
}

// ---------------------------------------------------------------------------
// Connection flag accessors
//
// Fern types `ToolConnection.flags` as `Record<string, LabelJsonOutput | null>`
// because the backend model is open-ended. In practice the server only stores
// booleans there; these helpers do the cast in one place so call sites stay
// readable.
// ---------------------------------------------------------------------------

function readConnectionFlag(
    connection: ToolConnection | null | undefined,
    flag: string,
): boolean | undefined {
    const value = (connection?.flags as Record<string, unknown> | null | undefined)?.[flag]
    return typeof value === "boolean" ? value : undefined
}

export function isConnectionActive(connection: ToolConnection | null | undefined): boolean {
    return readConnectionFlag(connection, "is_active") ?? false
}

export function isConnectionValid(connection: ToolConnection | null | undefined): boolean {
    return readConnectionFlag(connection, "is_valid") ?? false
}

/** The connection must be linked again before it can be used. */
export function connectionNeedsReconnect(connection: ToolConnection | null | undefined): boolean {
    return readConnectionFlag(connection, "needs_reconnect") ?? false
}

/** The caller's default for its integration. */
export function isConnectionDefault(connection: ToolConnection | null | undefined): boolean {
    return connection?.is_default === true
}
