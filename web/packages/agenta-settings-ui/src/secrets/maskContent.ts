import {CustomSecretFormat, type NamedSecretRow} from "@agenta/entities/secret"

const STARS = "*******"

/** `abc*******xyz` for text (the server's preview; the API returns no value); key names for json when present. */
export const maskContent = (record: NamedSecretRow): string => {
    const {format, content, keyPreview} = record
    if (format === CustomSecretFormat.Json) {
        const keys = content && typeof content === "object" ? Object.keys(content) : []
        if (keys.length) return `{ ${keys.join(", ")} }`
        // The API returns no value to a user, so a stored JSON secret has no keys here.
        return content && typeof content === "object" ? "{ }" : STARS
    }
    const text = typeof content === "string" ? content : ""
    if (text.length > 12) return `${text.slice(0, 3)}${STARS}${text.slice(-3)}`
    if (text) return STARS
    return keyPreview ? keyPreview.replace(/\*+/, STARS) : STARS
}
