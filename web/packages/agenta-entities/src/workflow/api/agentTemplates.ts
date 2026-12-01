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

/** The builder's first message that a create-only load composes. */
export interface AgentTemplateFirstMessage {
    /** What the builder reads: the person's message, then the setup the template needs. */
    content: string
    /** What the person sees: the load's `initial_message`. */
    display_content: string
}

// Hand-written until the Fern client is regenerated with the new source union and the
// create-only load (`create_only`, `first_message`, no session ids).
export type AgentTemplateLoadRequest = Omit<AgentaApi.TemplateLoadRequest, "source"> & {
    source: AgentTemplateSource
    /** Create the agent only: no session starts, and the answer carries `first_message`. */
    create_only?: boolean
}
export type AgentTemplateLoadResult = Omit<
    AgentaApi.TemplateLoadResult,
    "session_id" | "execution_id" | "input_id"
> & {
    session_id: string | null
    execution_id: string | null
    input_id: string | null
    first_message?: AgentTemplateFirstMessage | null
}

export async function loadAgentTemplate(
    request: Omit<AgentTemplateLoadRequest, "project_id">,
    idempotencyKey: string,
    projectId: string,
): Promise<AgentTemplateLoadResult> {
    const result = await getWorkflowsClient().loadAgentTemplate(
        // The generated type still declares the internal source only.
        {...request, project_id: projectId} as unknown as AgentaApi.TemplateLoadRequest,
        {
            headers: {"Idempotency-Key": idempotencyKey},
        },
    )
    // The generated type does not declare the create-only answer yet.
    return result as unknown as AgentTemplateLoadResult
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
