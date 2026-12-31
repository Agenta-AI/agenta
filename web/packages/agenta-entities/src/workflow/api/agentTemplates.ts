import {getWorkflowsClient} from "@agenta/sdk/resources"
import {axios, getAgentaApiUrl} from "@agenta/shared/api"
import type {AgentaApi} from "@agentaai/api-client"
import {z} from "zod"

import {safeParseWithLogging} from "../../shared"

/** A bundled catalog template. */
export interface InternalAgentTemplateSource {
    kind: "internal"
    key: string
}

/** A template zip the user uploaded into a staging session. */
export interface UploadAgentTemplateSource {
    kind: "upload"
    staging_session_id: string
    attachment_id: string
}

/** The exact package bytes a validation accepted; load refuses a file that changed since. */
export interface AgentTemplateSourcePin {
    version: string
    digest: string
}

/** A template zip in a session's files, for example one the create-template skill wrote. */
export interface SessionFileAgentTemplateSource {
    kind: "session_file"
    session_id: string
    path: string
    pin?: AgentTemplateSourcePin
}

/** A package directory in a public GitHub repository, pinned to a full commit SHA. */
export interface GitHubAgentTemplateSource {
    kind: "github"
    repo_url: string
    commit: string
    path: string
}

export type AgentTemplateSource =
    | InternalAgentTemplateSource
    | UploadAgentTemplateSource
    | SessionFileAgentTemplateSource
    | GitHubAgentTemplateSource

// Hand-written until the Fern client is regenerated with the new source union.
export type AgentTemplateLoadRequest = Omit<AgentaApi.TemplateLoadRequest, "source"> & {
    source: AgentTemplateSource
}
export type AgentTemplateLoadResult = AgentaApi.TemplateLoadResult

export async function loadAgentTemplate(
    request: Omit<AgentTemplateLoadRequest, "project_id">,
    idempotencyKey: string,
    projectId: string,
): Promise<AgentTemplateLoadResult> {
    return getWorkflowsClient().loadAgentTemplate(
        // The generated type still declares the internal source only.
        {...request, project_id: projectId} as unknown as AgentaApi.TemplateLoadRequest,
        {
            headers: {"Idempotency-Key": idempotencyKey},
        },
    )
}

export type AgentTemplateEntry = AgentaApi.AgentTemplateEntry
export type AgentTemplatesQuery = AgentaApi.TemplatesQueryRequest

export async function queryAgentTemplates(
    projectId: string,
    query: AgentTemplatesQuery = {},
): Promise<AgentaApi.TemplatesResponse> {
    // maxRetries 0: the catalog query retries; transport retries on top multiplied into a 40s wait.
    return getWorkflowsClient().queryAgentTemplates(query, {
        queryParams: {project_id: projectId},
        maxRetries: 0,
    })
}

export type AgentTemplateRepositoryScan = AgentaApi.TemplateRepositoryScan

/** `POST /agent-templates/sources/scan`: list the template packages in a public GitHub repo. */
export async function scanAgentTemplateSource(
    projectId: string,
    request: AgentaApi.TemplateSourceScanRequest,
): Promise<AgentTemplateRepositoryScan> {
    return getWorkflowsClient().scanAgentTemplateSource(request, {
        queryParams: {project_id: projectId},
        maxRetries: 0,
        // The server allows a scan 120 seconds; the client default of 30 would cut it short.
        timeoutInSeconds: 130,
    })
}

const agentTemplateValidationIssueSchema = z.object({
    code: z.string(),
    path: z.string().nullable(),
    field: z.string().nullable(),
    message: z.string(),
    next_step: z.string().nullable(),
})

const agentTemplateValidationResultSchema = z.object({
    valid: z.boolean(),
    version: z.string().nullable(),
    digest: z.string().nullable(),
    supported_schema_versions: z.array(z.string()),
    issues: z.array(agentTemplateValidationIssueSchema),
})

export type AgentTemplateValidationIssue = z.infer<typeof agentTemplateValidationIssueSchema>
export type AgentTemplateValidationResult = z.infer<typeof agentTemplateValidationResultSchema>

/**
 * `POST /agent-templates/validate`: parse a template source without creating anything.
 * Raw axios only until the Fern client is regenerated with this endpoint.
 */
export async function validateAgentTemplate(
    source: AgentTemplateSource,
    projectId: string,
): Promise<AgentTemplateValidationResult | null> {
    if (!projectId) return null
    const response = await axios.post(
        `${getAgentaApiUrl()}/agent-templates/validate`,
        {source},
        {params: {project_id: projectId}},
    )
    return safeParseWithLogging(
        agentTemplateValidationResultSchema,
        response.data,
        "[validateAgentTemplate]",
    )
}

// ---------------------------------------------------------------------------
// Export: `POST /agent-templates/export/preview` and `POST /agent-templates/export`
// ---------------------------------------------------------------------------

const exportMetadataSchema = z.object({
    key: z.string(),
    name: z.string(),
    version: z.string(),
    description: z.string(),
})

const exportFileEntrySchema = z.object({
    path: z.string(),
    is_folder: z.boolean().default(false),
    size: z.number().default(0),
    is_selectable: z.boolean().default(true),
    reason: z.string().nullable().default(null),
    /** Of the bytes the preview scanned; null when the file was not scanned. */
    digest: z.string().nullable().default(null),
})

const exportPreviewSchema = z.object({
    metadata: exportMetadataSchema,
    contents: z.object({
        instructions: z.object({
            content: z.string(),
            size: z.number(),
            is_included_by_default: z.boolean().default(true),
        }),
        skills: z
            .array(
                z.object({
                    name: z.string(),
                    description: z.string(),
                    file_count: z.number(),
                    size: z.number(),
                    is_included_by_default: z.boolean().default(true),
                }),
            )
            .default([]),
        connections: z
            .array(
                z.object({
                    key: z.string(),
                    required: z.boolean(),
                    purpose: z.string(),
                    options: z.array(
                        z.object({
                            kind: z.enum(["gateway", "mcp"]),
                            provider: z.string().nullable().optional(),
                            integration: z.string().nullable().optional(),
                            server: z.string().nullable().optional(),
                        }),
                    ),
                    permissions: z
                        .object({
                            default: z.string().nullable().default(null),
                            tools: z.record(z.string(), z.string()).default({}),
                        })
                        .nullable()
                        .default(null),
                    setup_notes: z.string().nullable().optional(),
                    is_included_by_default: z.boolean().default(true),
                }),
            )
            .default([]),
        mcp_servers: z
            .array(
                z.object({
                    name: z.string(),
                    url: z.string(),
                    transport: z.literal("streamable-http").default("streamable-http"),
                    is_included_by_default: z.boolean().default(true),
                }),
            )
            .default([]),
        automations: z
            .array(
                z.object({
                    key: z.string(),
                    name: z.string(),
                    required: z.boolean(),
                    trigger_type: z.enum(["schedule", "subscription"]),
                    summary: z.string(),
                    inputs_fields: z.unknown().default(null),
                    setup_notes: z.string().nullable().optional(),
                    is_included_by_default: z.boolean().default(true),
                }),
            )
            .default([]),
        agent_files: z.array(exportFileEntrySchema).default([]),
        is_agent_files_truncated: z.boolean().default(false),
    }),
    excluded: z
        .array(
            z.object({
                kind: z.enum([
                    "runtime_setting",
                    "subagent",
                    "automation",
                    "mcp_server",
                    "connection",
                    "skill",
                    "agent_files",
                    "tool",
                ]),
                name: z.string(),
                reason: z.string(),
            }),
        )
        .default([]),
    possible_secrets: z
        .array(
            z.object({
                code: z.string(),
                path: z.string(),
                line: z.number(),
                excerpt: z.string(),
                message: z.string(),
            }),
        )
        .default([]),
    is_scan_incomplete: z.boolean().default(false),
    possible_secrets_note: z.string().nullable().default(null),
    content_digest: z.string(),
    limits: z.object({
        max_files: z.number(),
        max_file_bytes: z.number(),
        max_total_bytes: z.number(),
        max_archive_bytes: z.number(),
    }),
})

export type AgentTemplateExportPreviewResult = z.infer<typeof exportPreviewSchema>
export type AgentTemplateExportFileEntry = z.infer<typeof exportFileEntrySchema>
export type AgentTemplateExportPossibleSecret =
    AgentTemplateExportPreviewResult["possible_secrets"][number]
export type AgentTemplateExportExcludedItem = AgentTemplateExportPreviewResult["excluded"][number]
export type AgentTemplateExportMetadata = AgentaApi.AgentTemplateExportMetadata
export type AgentTemplateExportSelection = AgentaApi.AgentTemplateExportSelection
export type AgentTemplateExportPin = AgentaApi.AgentTemplateExportPin

/** A refused preview or export, with the server's `code` and sentence when it sent them. */
export class AgentTemplateExportError extends Error {
    readonly status: number | null
    readonly code: string | null
    readonly details: Record<string, unknown>
    /** The response body's own sentence; null when the body had none (an HTML page, a trace). */
    readonly serverMessage: string | null

    constructor({
        message,
        status,
        code,
        details,
        serverMessage = null,
    }: {
        message: string
        status: number | null
        code: string | null
        details?: Record<string, unknown>
        serverMessage?: string | null
    }) {
        super(message)
        this.name = "AgentTemplateExportError"
        this.status = status
        this.code = code
        this.details = details ?? {}
        this.serverMessage = serverMessage
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

/** The sentence of a FastAPI body: `{message}`, `{detail: "..."}` or `{detail: [{msg}]}`. */
const bodyMessage = (body: unknown): string | null => {
    if (!isRecord(body)) return null
    if (typeof body.message === "string" && body.message) return body.message
    const detail = body.detail
    if (typeof detail === "string" && detail) return detail
    if (isRecord(detail) && typeof detail.message === "string") return detail.message
    if (Array.isArray(detail)) {
        const parts = detail
            .map((item) => (isRecord(item) && typeof item.msg === "string" ? item.msg : null))
            .filter((msg): msg is string => Boolean(msg))
        if (parts.length) return parts.join(" ")
    }
    return null
}

/** A blob error body (the export asks for a blob) read back as JSON when it is JSON. */
const readErrorBody = async (data: unknown): Promise<unknown> => {
    if (typeof Blob !== "undefined" && data instanceof Blob) {
        try {
            return JSON.parse(await data.text())
        } catch {
            return null
        }
    }
    return data
}

/** Normalizes an axios or Fern failure into an `AgentTemplateExportError`. */
export const toAgentTemplateExportError = async (
    error: unknown,
): Promise<AgentTemplateExportError> => {
    if (error instanceof AgentTemplateExportError) return error
    let status: number | null = null
    let body: unknown = null
    if (isRecord(error) && isRecord(error.response)) {
        status = typeof error.response.status === "number" ? error.response.status : null
        body = await readErrorBody(error.response.data)
    } else if (isRecord(error) && "body" in error) {
        status = typeof error.statusCode === "number" ? error.statusCode : null
        body = error.body
    }
    const fallback = error instanceof Error && error.message ? error.message : String(error)
    const serverMessage = bodyMessage(body)
    return new AgentTemplateExportError({
        message: serverMessage ?? fallback,
        serverMessage,
        status,
        code: isRecord(body) && typeof body.code === "string" ? body.code : null,
        details: isRecord(body) && isRecord(body.details) ? body.details : undefined,
    })
}

/** `POST /agent-templates/export/preview`: what an export of the agent would hold. */
export async function previewAgentTemplateExport(
    projectId: string,
    agentId: string,
): Promise<AgentTemplateExportPreviewResult> {
    let data: unknown
    try {
        data = await getWorkflowsClient().previewAgentTemplateExport(
            {agent_id: agentId},
            {queryParams: {project_id: projectId}, maxRetries: 0},
        )
    } catch (error) {
        throw await toAgentTemplateExportError(error)
    }
    const preview = safeParseWithLogging(exportPreviewSchema, data, "[previewAgentTemplateExport]")
    if (!preview) {
        throw new AgentTemplateExportError({
            message: "The export preview has an unexpected shape.",
            status: null,
            code: null,
        })
    }
    return preview
}

export interface AgentTemplateExportArchive {
    blob: Blob
    filename: string
    key: string
    version: string
    digest: string | null
}

const headerOf = (headers: unknown, name: string): string | null => {
    if (!isRecord(headers)) return null
    const value =
        typeof headers.get === "function"
            ? (headers.get as (key: string) => unknown)(name)
            : headers[name.toLowerCase()]
    return typeof value === "string" && value ? value : null
}

/** The `filename="..."` of a Content-Disposition header, when it names one. */
const contentDispositionFilename = (header: string | null): string | null => {
    if (!header) return null
    const match = /filename="?([^";]+)"?/i.exec(header)
    return match?.[1]?.trim() || null
}

/**
 * `POST /agent-templates/export`: the validated package as `.zip` bytes. Raw axios because the
 * generated client drops a schemaless `application/zip` body.
 */
export async function exportAgentTemplate(
    projectId: string,
    request: {
        agent_id: string
        metadata: AgentTemplateExportMetadata
        selection: AgentTemplateExportSelection
        /** Refuses the export when the agent is not what this preview scanned. */
        pin: AgentTemplateExportPin
    },
): Promise<AgentTemplateExportArchive> {
    try {
        const response = await axios.post(`${getAgentaApiUrl()}/agent-templates/export`, request, {
            params: {project_id: projectId},
            responseType: "blob",
        })
        const key = headerOf(response.headers, "X-Template-Key") ?? request.metadata.key
        const version = headerOf(response.headers, "X-Template-Version") ?? request.metadata.version
        const blob =
            response.data instanceof Blob
                ? response.data
                : new Blob([response.data], {type: "application/zip"})
        return {
            blob,
            filename:
                contentDispositionFilename(headerOf(response.headers, "Content-Disposition")) ??
                `${key}-${version}.zip`,
            key,
            version,
            digest: headerOf(response.headers, "X-Template-Digest"),
        }
    } catch (error) {
        throw await toAgentTemplateExportError(error)
    }
}
