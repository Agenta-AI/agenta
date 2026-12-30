import type {DriveFileKind} from "@agenta/entities/drive"

const MB = 1024 * 1024
/** Text past this is never read into the page. */
export const PREVIEW_TEXT_CAP = 1.5 * MB

/** The most bytes a kind is drawn from. Null: the kind has no preview. */
export const previewCap = (kind: DriveFileKind): number | null => {
    switch (kind) {
        case "markdown":
        case "text":
        case "code":
        case "json":
        case "html":
        case "csv":
            return PREVIEW_TEXT_CAP
        case "image":
        case "pdf":
        case "audio":
        case "video":
        case "presentation":
            return 25 * MB
        case "spreadsheet":
        case "document":
            return 10 * MB
        case "other":
            return null
    }
}

export const isOverCap = (kind: DriveFileKind, bytes: number): boolean => {
    const cap = previewCap(kind)
    return cap !== null && bytes > cap
}
