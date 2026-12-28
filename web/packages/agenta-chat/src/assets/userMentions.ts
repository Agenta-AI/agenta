/** The composer's file, folder and skill chips, found again in a sent user turn. */
import type {MentionChipKind} from "@agenta/editor/palette"

/** An in-page href the markdown keeps as written; only the user turn's resolver draws it. */
export const MENTION_HREF_PREFIX = "#agenta-mention/"

export const mentionBasename = (path: string): string => {
    let end = path.length
    while (end > 0 && path[end - 1] === "/") end -= 1
    const trimmed = path.slice(0, end)
    return trimmed.split("/").pop() || trimmed
}

const linkFor = (chip: MentionChipKind, value: string, label: string): string =>
    `[${label.replace(/[[\]\\]/g, "\\$&")}](${MENTION_HREF_PREFIX}${chip}/${encodeURIComponent(value)})`

const NO_SKILLS: ReadonlySet<string> = new Set()

/** A skill chip as sent: `/name` as its own word. */
const SKILL_MENTION = /(^|[\s(])\/([a-z0-9][\w:.-]*\w|[a-z0-9])(?=$|[\s.,!?;:)])/gi

const skillLinks = (prose: string, skills: ReadonlySet<string>): string =>
    prose.replace(SKILL_MENTION, (typed: string, lead: string, name: string) =>
        skills.has(name) ? `${lead}${linkFor("skill", name, name)}` : typed,
    )

/** Inline prose: `@` + a code span is a file chip; other code spans stay; skills in the rest. */
const inlineLinks = (text: string, skills: ReadonlySet<string>): string => {
    let out = ""
    let prose = ""
    let i = 0
    while (i < text.length) {
        if (text[i] !== "`") {
            prose += text[i]
            i += 1
            continue
        }
        let run = 0
        while (text[i + run] === "`") run += 1
        const fence = "`".repeat(run)
        let close = text.indexOf(fence, i + run)
        // The closing run must be exactly as long as the opening one.
        while (close >= 0 && text[close + run] === "`") close = text.indexOf(fence, close + run + 1)
        if (close < 0) {
            prose += fence
            i += run
            continue
        }
        const inner = text.slice(i + run, close)
        if (prose.endsWith("@")) {
            const path = run > 1 ? inner.replace(/^ | $/g, "") : inner
            out += skillLinks(prose.slice(0, -1), skills)
            out += linkFor(path.endsWith("/") ? "folder" : "file", path, mentionBasename(path))
        } else {
            out += skillLinks(prose, skills) + text.slice(i, close + run)
        }
        prose = ""
        i = close + run
    }
    return out + skillLinks(prose, skills)
}

/**
 * The composer's chips, back as chips in the sent turn: each mention becomes an in-page link the
 * chat anchor draws. Fenced code blocks and plain code spans stay as typed, and so
 * does a `/word` that is no skill of the agent.
 */
export const toMentionLinks = (text: string, skills: ReadonlySet<string> = NO_SKILLS): string =>
    text
        .split(/(^```[\s\S]*?^```)/m)
        .map((part, index) => (index % 2 === 1 ? part : inlineLinks(part, skills)))
        .join("")

/** The chip a mention href names, else null (any other link draws as before). */
export const parseMentionHref = (
    href: string | undefined,
): {chip: MentionChipKind; value: string} | null => {
    if (!href?.startsWith(MENTION_HREF_PREFIX)) return null
    const rest = href.slice(MENTION_HREF_PREFIX.length)
    const cut = rest.indexOf("/")
    const chip = rest.slice(0, cut)
    if (cut < 0 || (chip !== "file" && chip !== "folder" && chip !== "skill")) return null
    try {
        return {chip, value: decodeURIComponent(rest.slice(cut + 1))}
    } catch {
        return null
    }
}
