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
