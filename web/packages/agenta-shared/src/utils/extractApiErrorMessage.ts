import {errorStatus} from "./errorStatus"

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

const PYDANTIC_MSG_PREFIX = /^(Value error|Assertion failed), /

function extractMessageFromPayload(payload: unknown): string | null {
    if (typeof payload === "string") {
        const trimmed = payload.trim()
        return trimmed || null
    }

    if (Array.isArray(payload)) {
        const messages = payload
            .map((item) => extractMessageFromPayload(item))
            .filter((message): message is string => Boolean(message))

        return messages.length > 0 ? messages.join(", ") : null
    }

    if (!isRecord(payload)) return null

    const nestedMessageKeys = ["status", "detail", "message", "error", "msg"] as const
    for (const key of nestedMessageKeys) {
        const message = extractMessageFromPayload(payload[key])
        // Pydantic prefixes a validator's own sentence with its error type.
        if (message) return key === "msg" ? message.replace(PYDANTIC_MSG_PREFIX, "") : message
    }

    return null
}

export type ErrorWithResponseStatus = Error & {response?: {status?: number}}

/**
 * Wraps an error value while preserving the HTTP response status, if present.
 * Pass an explicit `message` to override the message (e.g. when using extractApiErrorMessage).
 * Omit `message` to preserve the original error message.
 */
export function preserveResponseStatus(error: unknown, message?: string): ErrorWithResponseStatus {
    const err = (
        message !== undefined
            ? new Error(message)
            : error instanceof Error
              ? error
              : new Error(String(error))
    ) as ErrorWithResponseStatus
    const status = (error as {response?: {status?: number}})?.response?.status
    if (status !== undefined) {
        err.response = {status}
    }
    return err
}

/** The message in the JSON body of a failed call (Axios `response.data`, Fern `body`), else null. */
function messageOfBody(error: unknown): string | null {
    if (!isRecord(error)) return null
    const {response, body} = error
    for (const payload of [isRecord(response) ? response.data : undefined, body]) {
        if (typeof payload !== "object" || payload === null) continue
        const message = extractMessageFromPayload(payload)
        if (message) return message
    }
    return null
}

/**
 * The server's own sentence for a failed call, else null. An HTML error page, the client's own text
 * ("Request failed with status code 400") and the detail of a 500, a fault that nobody wrote a
 * sentence for, are not for a person.
 */
export function serverErrorMessage(error: unknown): string | null {
    return errorStatus(error) === 500 ? null : messageOfBody(error)
}

/**
 * Extract a human-readable API error message from thrown values, including
 * Axios/Fetch-style payloads like `{detail: {message: "..."}}` and Fern client errors.
 */
export function extractApiErrorMessage(error: unknown): string {
    if (isRecord(error) && "response" in error) {
        const response = error.response
        const responseData = isRecord(response) ? response.data : undefined
        const responseMessage = extractMessageFromPayload(responseData)
        if (responseMessage) return responseMessage
    }

    const bodyMessage = messageOfBody(error)
    if (bodyMessage) return bodyMessage

    const directMessage = extractMessageFromPayload(error)
    if (directMessage) return directMessage

    if (error instanceof Error && error.message) return error.message
    return String(error)
}
