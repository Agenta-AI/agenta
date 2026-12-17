import {presentToolPath} from "@agenta/entities/drive"
import {drivePathFromToolPath} from "@agenta/entities/session"
import {
    decodeDriveHref,
    isExternalHref,
    isInlineImage,
    isProtocolRelativeHref,
} from "@agenta/entity-ui/drive"

// A markdown link, not an image: a `<...>` target may hold spaces, a bare one one `(...)` group.
const MARKDOWN_LINK =
    /(?<!!)\[[^\]\n]*\]\(\s*(?:<([^<>\n]+)>|((?:[^()\s<>]|\([^()\s]*\))+))(?:\s+["'][^"'\n]*["'])?\s*\)/g
// Code shows a link's syntax; it does not offer the file.
const CODE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g

/** The drive paths an answer links to, in the order it links them. */
export const answerLinkedPaths = (texts: readonly string[]): string[] => {
    const paths = new Set<string>()
    for (const text of texts) {
        for (const match of text.replace(CODE, "").matchAll(MARKDOWN_LINK)) {
            const href = match[1] ?? match[2]
            if (isExternalHref(href) || isProtocolRelativeHref(href)) continue
            const path = decodeDriveHref(href.split(/[?#]/)[0]).replace(/^\.\//, "")
            // A folder has no card, and a `..` segment names a file outside the drive.
            if (!path || path.endsWith("/") || path.split("/").includes("..")) continue
            paths.add(path)
        }
    }
    return [...paths]
}

/** The path as the drive presents it, so a tool path and a link to one file compare equal. */
const presentedPath = (toolPath: string, homeSlug: string | null): string | null => {
    const drivePath = drivePathFromToolPath(toolPath)
    return drivePath ? presentToolPath(drivePath, homeSlug) : null
}

/** The files an answer links to that no step changed, as the drive presents their paths. A
 * picture is left out: the answer shows it itself. */
export const linkedFiles = ({
    answers,
    changed,
    homeSlug = null,
}: {
    answers: readonly string[]
    /** Tool paths the turn already shows a card for. */
    changed: readonly string[]
    /** The home drive's slug: a write under its mount presents under `agent-files/`. */
    homeSlug?: string | null
}): string[] => {
    const seen = new Set(changed.map((path) => presentedPath(path, homeSlug)))
    const linked: string[] = []
    for (const link of answerLinkedPaths(answers)) {
        const path = presentedPath(link, homeSlug)
        if (!path || seen.has(path) || isInlineImage(path)) continue
        seen.add(path)
        linked.push(path)
    }
    return linked
}
