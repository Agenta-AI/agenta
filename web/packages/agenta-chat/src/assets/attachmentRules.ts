// Canonical since the desktop re-plumb: the OSS copy (assets/attachments.ts) is deleted and
// both apps import this. Named attachmentRules.ts because src/model/attachments.ts already
// holds the `PendingAttachment` staged-file type.
import {createT, formatLocale} from "@agenta/i18n"
import chatMessagesCatalog from "@agenta/i18n/catalogs/chat.messages"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"

const tNow = createT(chatMessagesCatalog)
const tTranscript = createT(chatTranscriptCatalog)

/** Attachment guardrails for files staged in the agent composer (uploads or inline sends). */

export type AttachmentKind = "image" | "audio" | "document" | "other"

/** Media types per kind: exact types (`application/pdf`) or `type/` prefixes (`image/`). */
const KIND_TYPES: Record<AttachmentKind, string[]> = {
    image: ["image/"],
    audio: ["audio/"],
    document: ["application/pdf", "text/", "application/json"],
    other: [],
}

/** `accept` hints for the native picker (a hint only — drag/paste is validated regardless). */
const KIND_ACCEPT_ATTR: Record<AttachmentKind, string> = {
    image: "image/*",
    audio: "audio/*",
    document: "application/pdf,text/plain,text/markdown,text/csv,.md,.csv,application/json",
    other: "",
}

const kindNoun = (kind: AttachmentKind): string =>
    kind === "image"
        ? tNow("chat.messages.kindImages")
        : kind === "audio"
          ? tNow("chat.messages.kindAudio")
          : kind === "document"
            ? tNow("chat.messages.kindDocuments")
            : tNow("chat.messages.kindOther")

export interface AttachmentLimits {
    /** Max files per message, across all kinds. */
    maxCount: number
    /** Kinds the composer accepts. Narrowing this is how capability gating plugs in. */
    kinds: AttachmentKind[]
    /** Max bytes per file, per kind. */
    maxBytes: Record<AttachmentKind, number>
}

const MB = 1024 * 1024

export const DEFAULT_ATTACHMENT_LIMITS: AttachmentLimits = {
    maxCount: 100,
    kinds: ["image", "audio", "document", "other"],
    maxBytes: {
        // A photo off a phone clears 5 MB routinely.
        image: 10 * MB,
        // Our own recordings cap near 2.4 MB; the headroom is for uploaded clips.
        audio: 15 * MB,
        document: 10 * MB,
        other: 10 * MB,
    },
}

/** Which kind a media type belongs to. */
export const kindForType = (mediaType: string): AttachmentKind => {
    for (const kind of ["image", "audio", "document"] as const) {
        const matches = KIND_TYPES[kind].some((t) =>
            t.endsWith("/") ? mediaType.startsWith(t) : mediaType === t,
        )
        if (matches) return kind
    }
    return "other"
}

/** `accept` attribute for the native file picker, built from the enabled kinds. */
export const acceptAttrFor = (limits: AttachmentLimits): string =>
    limits.kinds.includes("other") ? "" : limits.kinds.map((k) => KIND_ACCEPT_ATTR[k]).join(",")

/** Human summary of what is accepted, e.g. "Images, audio, and documents". */
export const describeAccepted = (limits: AttachmentLimits): string => {
    const nouns = limits.kinds.map(kindNoun)
    if (nouns.length === 0) return tNow("chat.messages.noAttachments")
    // The list joiner follows the active language ("a and b", "a, b, and c" in English).
    // (This is user-visible — the composer's empty state renders it.)
    const sentence = new Intl.ListFormat(formatLocale() ?? "en-US", {
        style: "long",
        type: "conjunction",
    }).format(nouns)
    return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

/** Compact human size: `820 KB`, `4.2 MB`. */
export const formatBytes = (n: number): string => {
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
    return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export interface AttachmentRejection {
    /** The file's name, for the inline message. */
    name: string
    /** Why it was rejected (verb phrase): "is too large, max 10.0 MB supported". */
    reason: string
}

export interface AttachmentValidation {
    accepted: File[]
    rejections: AttachmentRejection[]
}

/**
 * Validate a batch of incoming files against the limits, given how many are already attached.
 * Returns the files to add (in order, capped to the remaining slots) and a rejection per file
 * that didn't make it; the files over the count limit share one rejection. Pure: callers own state and messaging.
 */
export const validateIncoming = (
    incoming: File[],
    currentCount: number,
    limits: AttachmentLimits = DEFAULT_ATTACHMENT_LIMITS,
    {
        allowOversized = false,
    }: {
        /** Accept files over the per-kind cap. The host uploads them to the session drive. */
        allowOversized?: boolean
    } = {},
): AttachmentValidation => {
    const accepted: File[] = []
    const rejections: AttachmentRejection[] = []
    const overCount: File[] = []
    let remaining = limits.maxCount - currentCount

    for (const file of incoming) {
        const type = file.type || "application/octet-stream"
        const kind = kindForType(type)

        if (!limits.kinds.includes(kind)) {
            // "Not supported · .exe": the extension says which kind.
            const ext = file.name.includes(".") ? file.name.split(".").pop() : ""
            const reason = tNow("chat.messages.unsupportedType")
            rejections.push({name: file.name, reason: ext ? `${reason} · .${ext}` : reason})
            continue
        }
        const maxBytes = limits.maxBytes[kind]
        if (file.size > maxBytes && !allowOversized) {
            rejections.push({
                name: file.name,
                reason: tNow("chat.messages.tooLargeMax", {size: formatBytes(maxBytes)}),
            })
            continue
        }
        if (remaining <= 0) {
            overCount.push(file)
            continue
        }
        accepted.push(file)
        remaining -= 1
    }

    if (overCount.length > 0) {
        rejections.push({
            name:
                overCount.length === 1
                    ? overCount[0].name
                    : tTranscript("chat.transcript.moreAttachments", {count: overCount.length}),
            reason: tNow("chat.messages.exceedsFileLimit", {count: limits.maxCount}),
        })
    }

    return {accepted, rejections}
}

/** Whether a file is over its kind's attachment cap, so it goes to the session drive instead. */
export const exceedsAttachmentLimit = (
    file: Pick<File, "size" | "type">,
    limits: AttachmentLimits = DEFAULT_ATTACHMENT_LIMITS,
): boolean => file.size > limits.maxBytes[kindForType(file.type || "application/octet-stream")]

/** A file kind the Files drawer can preview; audio is excluded because it plays in its card. */
export const isViewable = (mediaType: string): boolean =>
    mediaType.startsWith("image/") ||
    mediaType.startsWith("video/") ||
    mediaType === "application/pdf" ||
    mediaType.startsWith("text/") ||
    mediaType === "application/json"
