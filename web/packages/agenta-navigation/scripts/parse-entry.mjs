// Parses one docs changelog entry (docs/blog/entries/*.mdx) into a release entry.
// build-releases.mjs runs it over every entry; the unit tests import it directly.

const DOCS_ORIGIN = "https://agenta.ai/docs"
const VERSION_TAG = /^v\d+\.\d+\.\d+$/
// The app compares the parts of a patch version as text, so a patch must be written plainly.
const PLAIN_VERSION = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SECURITY_TAG = "security"
/** The covers the What's new dialog can draw. A demo video wins over a cover. */
export const RELEASE_COVERS = ["builder", "models", "channels"]

const unquote = (raw) => {
    const value = raw.trim()
    if (value.startsWith('"')) return JSON.parse(value)
    if (value.startsWith("'")) return value.slice(1, -1).replace(/''/g, "'")
    return value
}

const parseInlineList = (raw) =>
    raw
        .trim()
        .replace(/^\[|\]$/g, "")
        .split(",")
        .map((item) => unquote(item))
        .filter(Boolean)

// Parses only the frontmatter subset the changelog uses, and throws on anything else.
export const parseFrontmatter = (source, file) => {
    const match = /^---\n([\s\S]*?)\n---\n/.exec(source)
    if (!match) throw new Error(`${file}: no frontmatter`)
    const data = {}
    let listKey = null
    for (const line of match[1].split("\n")) {
        if (!line.trim()) continue
        const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
        if (top) {
            const [, key, rest] = top
            listKey = null
            if (rest === "") {
                data[key] = []
                listKey = key
            } else if (rest.startsWith("[")) data[key] = parseInlineList(rest)
            else data[key] = unquote(rest)
            continue
        }
        const item = /^\s+-\s+([\w-]+):\s*(.+)$/.exec(line)
        const field = /^\s+([\w-]+):\s*(.+)$/.exec(line)
        if (listKey && item) data[listKey].push({[item[1]]: unquote(item[2])})
        else if (listKey && field && data[listKey].length > 0)
            data[listKey].at(-1)[field[1]] = unquote(field[2])
        else throw new Error(`${file}: unsupported frontmatter line: ${line}`)
    }
    return data
}

// The same rule as `isLaterPatch` in src/releases/feed.ts: same major and minor, higher patch.
const isLaterPatch = (value, version) => {
    if (typeof value !== "string" || !PLAIN_VERSION.test(value)) return false
    const [x, y] = [value, version].map((tag) => tag.slice(1).split(".").map(Number))
    return x[0] === y[0] && x[1] === y[1] && x[2] > y[2]
}

/** Newest first. Every value must be a later patch of the entry's version. */
const parsePatches = (value, version, file) => {
    if (value === undefined) return []
    if (!Array.isArray(value) || !value.every((patch) => isLaterPatch(patch, version)))
        throw new Error(
            `${file}: patches must list later patches of ${version}, written like v0.132.1`,
        )
    return sortPatches(value)
}

/** Newest first, without duplicates. */
export const sortPatches = (patches) =>
    [...new Set(patches)].sort((a, b) => Number(b.split(".")[2]) - Number(a.split(".")[2]))

const parseItems = (value, key, file, patches) => {
    if (value === undefined) return []
    if (!Array.isArray(value)) throw new Error(`${file}: ${key} must be a list`)
    return value.map((entry) => {
        if (typeof entry?.area !== "string" || typeof entry?.text !== "string")
            throw new Error(`${file}: every ${key} item needs an area and a text`)
        if (entry.since !== undefined && !patches.includes(entry.since))
            throw new Error(`${file}: every since in ${key} must be listed in patches`)
        return {
            area: entry.area,
            text: checkHttpsOnly(entry.text, `${file}: ${key}`),
            ...(entry.since ? {since: entry.since} : {}),
        }
    })
}

// Instances drop a release with a longer list (`MAX_LIST_LENGTH` in src/releases/feed.ts).
const MAX_LIST_LENGTH = 50

/**
 * Fails on rules that span entries: a patch that is the version tag of another entry (a
 * security fix has its own entry), a patch listed by more than one entry, and a merged list
 * longer than instances accept. Each entry carries its `file` name.
 */
export const checkReleases = (releases, entries) => {
    const listedBy = new Map()
    for (const entry of entries)
        for (const patch of entry.patches) {
            if (listedBy.has(patch))
                throw new Error(
                    `${entry.file}: ${patch} is already listed by ${listedBy.get(patch)}`,
                )
            listedBy.set(patch, entry.file)
        }
    const ids = new Set(releases.map((release) => release.id))
    for (const release of releases) {
        const where = entries
            .filter((entry) => entry.version === release.id)
            .map((entry) => entry.file)
            .join(", ")
        const tagged = (release.patches ?? []).find((patch) => ids.has(patch))
        if (tagged)
            throw new Error(`${where}: ${tagged} has its own entry, so it cannot be a patch`)
        for (const key of ["features", "improvements", "fixes", "patches"])
            if ((release[key]?.length ?? 0) > MAX_LIST_LENGTH)
                throw new Error(`${where}: ${release.id} has more than 50 ${key}`)
    }
}

// Instances show only https links and images; fail here so the feed never carries another one.
const HTTP_LINK = /\bhttp:/i
const checkHttpsOnly = (markdown, where) => {
    if (HTTP_LINK.test(markdown)) throw new Error(`${where}: links and images must use https`)
    return markdown
}

const absolutizeLinks = (markdown) => markdown.replace(/\]\(\/(?!\/)/g, `](${DOCS_ORIGIN}/`)

// Skips MDX tag and comment lines until they close, then escapes any stray "<".
const stripMdx = (markdown) => {
    const kept = []
    let inMdx = false
    for (const line of markdown.split("\n")) {
        const text = line.trim()
        if (!inMdx && (text.startsWith("<") || text.startsWith("{/*"))) inMdx = true
        if (!inMdx) kept.push(line)
        else if (text.endsWith(">") || text.endsWith("*/}")) inMdx = false
    }
    return kept
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .replace(/</g, "&lt;")
}

const parseCover = (value, file) => {
    if (value === undefined) return undefined
    if (!RELEASE_COVERS.includes(value))
        throw new Error(`${file}: cover must be one of ${RELEASE_COVERS.join(", ")}`)
    return value
}

// `upgrade_notes`: where the release's extra upgrade steps are, a docs path or an https link.
const parseUpgradeNotes = (value, file) => {
    if (value === undefined) return undefined
    const link =
        typeof value === "string" && value.startsWith("/") ? `${DOCS_ORIGIN}${value}` : value
    if (typeof link !== "string" || !/^https:\/\/[^\s]+$/.test(link))
        throw new Error(`${file}: upgrade_notes must be a docs path or an https link`)
    return link
}

/** Returns null for an entry without a version tag. */
export const parseEntry = (source, name) => {
    const data = parseFrontmatter(source, name)
    const tags = Array.isArray(data.tags) ? data.tags : []
    const version = tags.find((tag) => VERSION_TAG.test(tag))
    if (!version) return null
    for (const key of ["title", "slug", "date"])
        if (typeof data[key] !== "string" || !data[key]) throw new Error(`${name}: missing ${key}`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) throw new Error(`${name}: date must be YYYY-MM-DD`)
    const summary = /<Summary>([\s\S]*?)<\/Summary>/.exec(source)
    if (!summary) throw new Error(`${name}: a versioned entry needs a <Summary>`)
    const stream =
        /<Stream\b[^>]*?\bsrc="([^"]+)"/.exec(source) ??
        /cloudflarestream\.com\/([0-9a-f]{32})\//.exec(source)
    const cover = parseCover(data.cover, name)
    const upgradeNotesLink = parseUpgradeNotes(data.upgrade_notes, name)
    const patches = parsePatches(data.patches, version, name)
    return {
        version,
        securityFix: tags.includes(SECURITY_TAG),
        ...(upgradeNotesLink ? {upgradeNotesLink} : {}),
        date: data.date,
        feature: {
            id: data.slug,
            title: data.title,
            body: checkHttpsOnly(absolutizeLinks(stripMdx(summary[1])), `${name}: <Summary>`),
            link: `${DOCS_ORIGIN}/changelog/${data.slug}`,
            ...(stream ? {streamVideoId: stream[1]} : cover ? {cover} : {}),
        },
        improvements: parseItems(data.improvements, "improvements", name, patches),
        fixes: parseItems(data.fixes, "fixes", name, patches),
        patches,
    }
}
