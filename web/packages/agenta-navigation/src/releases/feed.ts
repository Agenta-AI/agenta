import type {NewerVersion, Notice, Release, ReleaseCover, ReleaseItem, UpdateSize} from "./index"

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/

/** Whether `value` has the `Release.id` form, e.g. "v0.128.11". */
export const isVersion = (value: unknown): value is string =>
    typeof value === "string" && VERSION.test(value)

/** Compares by number, so v0.128.10 is newer than v0.128.9. Negative when `a` is older. */
export const compareVersions = (a: string, b: string): number => {
    const x = VERSION.exec(a)
    const y = VERSION.exec(b)
    if (!x || !y) throw new Error(`Not a version: ${x ? b : a}`)
    for (let i = 1; i <= 3; i++) {
        const diff = Number(x[i]) - Number(y[i])
        if (diff !== 0) return diff
    }
    return 0
}

/** Whether `value` is a later patch of the release's minor: same major and minor, higher patch. */
export const isLaterPatch = (value: unknown, release: Release): boolean => {
    const patch = isVersion(value) ? VERSION.exec(value) : null
    const minor = VERSION.exec(release.id)
    return Boolean(
        patch &&
        minor &&
        patch[1] === minor[1] &&
        patch[2] === minor[2] &&
        Number(patch[3]) > Number(minor[3]),
    )
}

/** The highest version the release covers: its id or one of its patches. */
export const newestVersion = (release: Release): string =>
    (release.patches ?? []).reduce(
        (newest, patch) => (compareVersions(patch, newest) > 0 ? patch : newest),
        release.id,
    )

// The feed is remote data: bound what it may hold, and drop an entry the dialog cannot render
// rather than draw it half.
const MAX_FEED_RELEASES = 50
const MAX_FEED_NOTICES = 10
const MAX_LIST_LENGTH = 50
const MAX_TITLE_LENGTH = 300
const MAX_BODY_LENGTH = 20_000

const isText = (value: unknown, max: number): value is string =>
    typeof value === "string" && value.length <= max

const isHttpsLink = (value: unknown): value is string =>
    isText(value, 2_000) && /^https:\/\/[^\s]+$/.test(value)

// Release bodies are Markdown. The dialog renders them with only https links and images, and item
// text renders as plain text, so the text itself is never a reason to drop a release.
const isReleaseBody = (value: unknown): value is string => isText(value, MAX_BODY_LENGTH)

const isReleaseItem = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false
    const item = value as {area?: unknown; text?: unknown}
    return isText(item.area, MAX_TITLE_LENGTH) && isReleaseBody(item.text)
}

const isRelease = (value: unknown): value is Release => {
    if (!value || typeof value !== "object") return false
    const release = value as Partial<Release>
    return (
        isVersion(release.id) &&
        isText(release.date, MAX_TITLE_LENGTH) &&
        Array.isArray(release.features) &&
        release.features.length > 0 &&
        release.features.length <= MAX_LIST_LENGTH &&
        release.features.every(
            (feature) =>
                isText(feature?.id, MAX_TITLE_LENGTH) &&
                isText(feature.title, MAX_TITLE_LENGTH) &&
                isReleaseBody(feature.body) &&
                (feature.streamVideoId === undefined ||
                    (typeof feature.streamVideoId === "string" &&
                        /^[A-Za-z0-9]{1,64}$/.test(feature.streamVideoId))),
        ) &&
        Array.isArray(release.improvements) &&
        release.improvements.length <= MAX_LIST_LENGTH &&
        release.improvements.every(isReleaseItem) &&
        Array.isArray(release.fixes) &&
        release.fixes.length <= MAX_LIST_LENGTH &&
        release.fixes.every(isReleaseItem) &&
        (release.securityFix === undefined || release.securityFix === true) &&
        (release.upgradeNotesLink === undefined || typeof release.upgradeNotesLink === "string")
    )
}

// The covers this build can draw (scripts/parse-entry.mjs keeps the same list).
const KNOWN_COVERS: readonly unknown[] = ["builder", "models", "channels"] satisfies ReleaseCover[]

const withSafeSince = ({since, ...item}: ReleaseItem): ReleaseItem => ({
    ...item,
    ...(isVersion(since) ? {since} : {}),
})

// A bad link, a cover this build cannot draw, or bad patch data must not hide the release (it
// may carry a security fix): only that field goes.
const withSafeFields = ({upgradeNotesLink, patches, ...release}: Release): Release => ({
    ...release,
    ...(isHttpsLink(upgradeNotesLink) ? {upgradeNotesLink} : {}),
    ...(Array.isArray(patches) &&
    patches.length <= MAX_LIST_LENGTH &&
    patches.every((patch) => isLaterPatch(patch, release))
        ? {patches}
        : {}),
    features: release.features.map(({link, cover, ...feature}) => ({
        ...feature,
        ...(isHttpsLink(link) ? {link} : {}),
        ...(KNOWN_COVERS.includes(cover) ? {cover} : {}),
    })),
    improvements: release.improvements.map(withSafeSince),
    fixes: release.fixes.map(withSafeSince),
})

/**
 * The bundled list plus the feed's releases, newest first. The bundled copy of a release wins
 * (it is what this build shipped) unless the feed copy names a newer patch.
 */
export const mergeReleases = (bundled: Release[], feed: readonly unknown[] = []): Release[] => {
    const byId = new Map(bundled.map((release) => [release.id, release]))
    const feedIds = new Set<string>()
    let changed = false
    for (const release of feed.slice(0, MAX_FEED_RELEASES).filter(isRelease).map(withSafeFields)) {
        if (feedIds.has(release.id)) continue
        feedIds.add(release.id)
        const current = byId.get(release.id)
        if (current && compareVersions(newestVersion(release), newestVersion(current)) <= 0)
            continue
        // A feed copy never takes away the security flag that this build shipped.
        byId.set(release.id, current?.securityFix ? {...release, securityFix: true} : release)
        changed = true
    }
    if (!changed) return bundled
    return [...byId.values()].sort((a, b) => compareVersions(b.id, a.id))
}

/** Releases newer than the running version. None when the version is unknown. */
export const newerReleases = (releases: Release[], version: string | null): Release[] =>
    isVersion(version) ? releases.filter((release) => compareVersions(release.id, version) > 0) : []

/**
 * Every version above `running` (release ids and their patches), each once, newest first. A
 * version with its own entry is paired with that release. Empty when the version is unknown.
 */
export const newerVersions = (releases: Release[], running: string | null): NewerVersion[] => {
    if (!isVersion(running)) return []
    const byVersion = new Map<string, NewerVersion>()
    for (const release of releases) byVersion.set(release.id, {version: release.id, release})
    for (const release of releases)
        for (const version of release.patches ?? [])
            if (!byVersion.has(version)) byVersion.set(version, {version, release})
    return [...byVersion.values()]
        .filter(({version}) => compareVersions(version, running) > 0)
        .sort((a, b) => compareVersions(b.version, a.version))
}

/** The newest release with a security fix that the running version does not have yet. */
export const latestSecurityRelease = (
    releases: Release[],
    version: string | null,
): Release | null => newerReleases(releases, version).find((release) => release.securityFix) ?? null

/**
 * How big the newest update that is not installed is, for the color of the update marks. Agenta
 * versions are 0.MINOR.PATCH, so a newer minor (or major) is "minor" and only patches that are not
 * installed is "patch". Any not-installed version that is a release with a security fix makes it
 * "security", whatever the size. Null when the instance is not behind or the running version is
 * unknown.
 */
export const updateSize = (
    notInstalled: NewerVersion[],
    version: string | null,
): UpdateSize | null => {
    const running = isVersion(version) ? VERSION.exec(version) : null
    const newest = notInstalled[0] ? VERSION.exec(notInstalled[0].version) : null
    if (!running || !newest) return null
    if (notInstalled.some(({version, release}) => version === release.id && release.securityFix))
        return "security"
    return running[1] === newest[1] && running[2] === newest[2] ? "patch" : "minor"
}

/** Whether every filter the notice sets matches this instance. */
export const noticeApplies = (
    notice: Notice,
    {version, edition}: {version: string | null; edition: "oss" | "ee"},
): boolean => {
    if (notice.editions && !notice.editions.includes(edition)) return false
    if (notice.minVersion || notice.maxVersion) {
        if (!isVersion(version)) return false
        if (isVersion(notice.minVersion) && compareVersions(version, notice.minVersion) < 0)
            return false
        if (isVersion(notice.maxVersion) && compareVersions(version, notice.maxVersion) > 0)
            return false
    }
    return true
}

const NOTICE_SEVERITIES = new Set(["info", "warning"])

const isStringList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string")

/** The feed's notices that are well formed; anything else is dropped. */
export const parseNotices = (feed: readonly unknown[] = []): Notice[] =>
    feed.slice(0, MAX_FEED_NOTICES).filter((value): value is Notice => {
        if (!value || typeof value !== "object") return false
        const notice = value as Partial<Notice>
        return (
            isText(notice.id, MAX_TITLE_LENGTH) &&
            isText(notice.title, MAX_TITLE_LENGTH) &&
            isText(notice.body, MAX_BODY_LENGTH) &&
            isHttpsLink(notice.link) &&
            NOTICE_SEVERITIES.has(notice.severity ?? "") &&
            (notice.editions === undefined || isStringList(notice.editions)) &&
            (notice.minVersion === undefined || isVersion(notice.minVersion)) &&
            (notice.maxVersion === undefined || isVersion(notice.maxVersion))
        )
    })
