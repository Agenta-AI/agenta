/**
 * The API's own sentence for a refusal written for people ("This role is not available on your
 * plan."), else the fallback. Never the transport's text.
 */
export const apiErrorMessage = (error: unknown, fallback: string): string => {
    const detail = (error as {body?: {detail?: unknown}} | null)?.body?.detail
    return typeof detail === "string" ? detail : fallback
}
