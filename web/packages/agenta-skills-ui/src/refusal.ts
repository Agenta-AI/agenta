import {extractApiErrorMessage} from "@agenta/shared/utils"

/** Why the registry does not take a skill (a 4xx answer); null when a retry can work. */
export const refusalOf = (error: unknown): string | null =>
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number" &&
    error.statusCode >= 400 &&
    error.statusCode < 500
        ? extractApiErrorMessage(error)
        : null

/** The registry got a newer revision than the one that this save started from. */
export const isRevisionConflict = (error: unknown): boolean => {
    if (typeof error !== "object" || error === null || !("body" in error)) return false
    const {body} = error
    if (typeof body !== "object" || body === null || !("detail" in body)) return false
    const {detail} = body
    return (
        typeof detail === "object" &&
        detail !== null &&
        "code" in detail &&
        detail.code === "revision_conflict"
    )
}
