/**
 * Data URI / Base64 / URL detection utilities.
 *
 * Pure functions with no external dependencies.
 */

/**
 * Allowlist of inert MIME types that may be rendered inline from blob URLs.
 * Active document types (`text/html`, `image/svg+xml`, `application/xhtml+xml`,
 * `text/xml`, `application/xml`, etc.) are intentionally excluded.
 */
export const SAFE_ATTACHMENT_MIME_TYPES: ReadonlySet<string> = new Set([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "application/pdf",
    "text/plain",
    "application/json",
])

/** Fallback MIME type used for non-allowlisted attachment blobs so browsers download them. */
export const FALLBACK_ATTACHMENT_MIME_TYPE = "application/octet-stream"

const normalizeMimeType = (mimeType: string | undefined | null): string => {
    if (!mimeType) return ""
    const semiIndex = mimeType.indexOf(";")
    const base = semiIndex === -1 ? mimeType : mimeType.slice(0, semiIndex)
    return base.trim().toLowerCase()
}

/**
 * Check whether a MIME type is on the inert attachment allowlist.
 * Parses case-insensitively and ignores parameters such as `;charset=utf-8`.
 */
export const isSafeAttachmentMimeType = (mimeType: string | undefined | null): boolean => {
    return SAFE_ATTACHMENT_MIME_TYPES.has(normalizeMimeType(mimeType))
}

/**
 * Extract the normalized base MIME type from a `data:` URI header
 * (for example, `data:text/plain;charset=utf-8;base64,...` -> `text/plain`).
 */
export const extractDataUriMimeType = (dataUri: string): string => {
    const commaIndex = dataUri.indexOf(",")
    if (commaIndex === -1) return ""
    const header = dataUri.slice(0, commaIndex)
    if (!/^data:/i.test(header)) return ""
    return normalizeMimeType(header.slice(5))
}

/**
 * Resolve a MIME type to its normalized value when allowlisted,
 * or `application/octet-stream` otherwise.
 */
export const resolveSafeAttachmentMimeType = (mimeType: string | undefined | null): string => {
    const normalized = normalizeMimeType(mimeType)
    return SAFE_ATTACHMENT_MIME_TYPES.has(normalized) ? normalized : FALLBACK_ATTACHMENT_MIME_TYPE
}

/** Check whether a string is a `data:…;base64,…` URI. */
export const isBase64 = (value: string): boolean => {
    const commaIndex = value.indexOf(",")
    if (commaIndex === -1) return false
    const header = value.slice(0, commaIndex)
    return /^data:/i.test(header) && /;\s*base64$/i.test(header)
}

/**
 * Read a `charset` parameter from a `data:` URI header, when it is a plain token
 * (for example, `data:text/plain;charset=utf-16le;base64,...` -> `utf-16le`).
 */
const extractDataUriCharset = (header: string): string | undefined => {
    const match = /;\s*charset\s*=\s*"?([a-z0-9._:-]+)"?\s*(?:;|$)/i.exec(header)
    return match ? match[1].toLowerCase() : undefined
}

/**
 * Convert a `data:…;base64,…` URI to a blob object-URL.
 * Allowlisted inert MIME types keep their normalized type; all other types
 * fall back to `application/octet-stream`. Allowlisted `text/*` types keep a
 * declared charset, so the browser decodes the text correctly.
 * Returns the original string when conversion fails or the input is not base64.
 */
export const dataUriToObjectUrl = (dataUri: string): string => {
    if (!isBase64(dataUri)) return dataUri
    try {
        const commaIndex = dataUri.indexOf(",")
        if (commaIndex === -1) return dataUri

        const safeMimeType = resolveSafeAttachmentMimeType(extractDataUriMimeType(dataUri))
        const charset = safeMimeType.startsWith("text/")
            ? extractDataUriCharset(dataUri.slice(0, commaIndex))
            : undefined
        const blobType = charset ? `${safeMimeType};charset=${charset}` : safeMimeType
        const base64 = dataUri.slice(commaIndex + 1)
        const byteCharacters = atob(base64)
        const byteNumbers = new Array(byteCharacters.length)
        for (let i = 0; i < byteCharacters.length; i++) {
            byteNumbers[i] = byteCharacters.charCodeAt(i)
        }
        const byteArray = new Uint8Array(byteNumbers)
        const blob = new Blob([byteArray], {type: blobType})
        return URL.createObjectURL(blob)
    } catch (error) {
        console.error("Unable to create preview URL from data URI", error)
        return dataUri
    }
}

/** Check whether a string looks like an HTTP(S) or blob URL. */
export const isUrl = (value: string): boolean => {
    return /^(blob:)?https?:\/\//.test(value)
}
