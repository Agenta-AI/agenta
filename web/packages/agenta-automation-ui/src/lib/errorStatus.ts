/** The HTTP status of a failed request, from axios or from the generated client. */
export const errorStatus = (error: unknown): number | undefined => {
    if (typeof error !== "object" || error === null) return undefined
    const {response, statusCode, status} = error as {
        response?: {status?: unknown}
        statusCode?: unknown
        status?: unknown
    }
    return [response?.status, statusCode, status].find(
        (value): value is number => typeof value === "number",
    )
}
