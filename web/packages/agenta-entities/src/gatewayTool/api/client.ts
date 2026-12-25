import {
    getToolsClient as getSdkToolsClient,
    getLowPriorityToolsClient as getSdkLowPriorityToolsClient,
} from "@agenta/sdk/resources"
import {projectIdAtom} from "@agenta/shared/state"
import {SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {getDefaultStore} from "jotai"

/**
 * Resource client for the gateway-tools API endpoints, taken from the
 * Fern-generated `@agentaai/api-client` via the workspace SDK singleton.
 *
 * The host app is responsible for initialising the SDK singleton at boot
 * (host, auth). All entities share the same instance through
 * `getAgentaSdkClient()`.
 */
export function getToolsClient() {
    return getSdkToolsClient()
}

/** Same client with the `priority: "low"` fetch hint — for secondary playground data
 * (connections/catalog) that must yield to render-critical traffic. */
export function getLowPriorityToolsClient() {
    return getSdkLowPriorityToolsClient()
}

/**
 * Per-request options that scope a Fern call to the current project.
 *
 * Fern's generated tool requests don't model `project_id` — the legacy axios
 * interceptor injected it as a query param via global middleware. We mirror
 * that behaviour by reading the shared `projectIdAtom` and emitting it
 * through Fern's `BaseRequestOptions.queryParams`.
 */
export function projectScopedRequest() {
    const projectId = getDefaultStore().get(projectIdAtom)
    return projectId ? {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT} : undefined
}
