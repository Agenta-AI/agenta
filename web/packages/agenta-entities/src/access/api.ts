import {getAccessClient} from "@agenta/sdk/resources"

const httpStatusOf = (error: unknown): number | undefined => {
    if (typeof error !== "object" || error === null) return undefined
    const fern = (error as {statusCode?: unknown}).statusCode
    if (typeof fern === "number") return fern
    const axios = (error as {response?: {status?: unknown}}).response?.status
    return typeof axios === "number" ? axios : undefined
}

/**
 * Does the signed-in person hold `action` in `projectId`?
 *
 * The backend answers with a status, not a body. Only a refusal (HTTP 403) reads as "no". A
 * network error or a server error throws, so a caller can tell "not allowed" from "could not find
 * out" and ask again, and a cached answer survives a failed refetch.
 */
export const checkProjectPermission = async (
    projectId: string,
    action: string,
): Promise<boolean> => {
    try {
        await getAccessClient().checkPermissions(
            {
                action,
                scope_type: "project",
                scope_id: projectId,
                resource_type: "service",
            },
            // Match auth scope to scope_id; session auth otherwise selects the default project.
            {queryParams: {project_id: projectId}},
        )
        return true
    } catch (error) {
        if (httpStatusOf(error) === 403) return false
        throw error
    }
}

/** The key prefix of every permission answer; invalidate it when the reader's role changes. */
export const projectPermissionQueryPrefix = ["project-permission"] as const

/** One cache entry per project and action, shared by the app hook and the package atoms. */
export const projectPermissionQueryKey = (projectId: string, action: string) => [
    ...projectPermissionQueryPrefix,
    projectId,
    action,
]
