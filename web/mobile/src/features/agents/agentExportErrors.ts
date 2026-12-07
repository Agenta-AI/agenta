/** Which sentence the modal shows for a failed preview or export. */
export type ExportErrorText =
    | {kind: "notFound" | "forbidden" | "invalidRequest" | "unexpected"}
    /** A structured refusal whose message the API words for people. */
    | {kind: "server"; message: string}

/** Codes whose `message` the API writes for people to read. */
const PEOPLE_WORDED_CODES = new Set(["template_export_invalid"])

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null

/**
 * Maps an `AgentTemplateExportError` to the sentence to show. Raw upstream bodies (HTML pages,
 * proxy text, traces) never reach the screen: anything unknown gets the fixed fallback.
 */
export const exportErrorText = (error: unknown): ExportErrorText => {
    if (!isRecord(error)) return {kind: "unexpected"}
    const {status, code, message} = error
    if (typeof code === "string" && PEOPLE_WORDED_CODES.has(code) && typeof message === "string")
        return {kind: "server", message}
    if (status === 404) return {kind: "notFound"}
    if (status === 403) return {kind: "forbidden"}
    if (status === 422) return {kind: "invalidRequest"}
    return {kind: "unexpected"}
}
