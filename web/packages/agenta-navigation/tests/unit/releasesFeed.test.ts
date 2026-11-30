import {describe, expect, it} from "vitest"

import type {Notice, Release} from "../../src/releases"
import {isSnoozeActive, SECURITY_WARNING_SNOOZE_MS} from "../../src/releases/dismissed"
import {
    compareVersions,
    isLaterPatch,
    latestSecurityRelease,
    mergeReleases,
    newerReleases,
    newerVersions,
    newestVersion,
    noticeApplies,
    parseNotices,
    updateSize,
} from "../../src/releases/feed"

const release = (id: string, extra: Partial<Release> = {}): Release => ({
    id,
    date: "2026-01-01",
    features: [{id: `entry-${id}`, title: id, body: "", link: "https://agenta.ai/docs"}],
    improvements: [],
    fixes: [],
    ...extra,
})

const notice = (extra: Partial<Notice> = {}): Notice => ({
    id: "notice",
    title: "Title",
    body: "Body",
    link: "https://agenta.ai/docs",
    severity: "info",
    ...extra,
})

const instance = {version: "v0.128.5", edition: "oss" as const}

describe("compareVersions", () => {
    it("compares by number, not as text", () => {
        expect(compareVersions("v0.128.10", "v0.128.9")).toBeGreaterThan(0)
        expect(compareVersions("v0.99.0", "v0.128.0")).toBeLessThan(0)
        expect(compareVersions("v1.0.0", "v0.200.200")).toBeGreaterThan(0)
        expect(compareVersions("v0.128.1", "v0.128.1")).toBe(0)
    })

    it("refuses a value that is not a version", () => {
        expect(() => compareVersions("0.128.1", "v0.128.1")).toThrow()
    })
})

describe("mergeReleases", () => {
    const bundled = [release("v0.127.3"), release("v0.127.2")]

    it("shows a newer release from the feed, newest first", () => {
        const merged = mergeReleases(bundled, [release("v0.128.1"), release("v0.128.0")])
        expect(merged.map((r) => r.id)).toEqual(["v0.128.1", "v0.128.0", "v0.127.3", "v0.127.2"])
    })

    it("does not duplicate a release the build already has, and keeps the bundled copy", () => {
        const feedCopy = release("v0.127.3", {date: "2030-01-01"})
        const merged = mergeReleases(bundled, [feedCopy, release("v0.128.0")])
        expect(merged.map((r) => r.id)).toEqual(["v0.128.0", "v0.127.3", "v0.127.2"])
        expect(merged[1]).toBe(bundled[0])
    })

    it("returns the bundled list as is when the feed is missing or empty", () => {
        expect(mergeReleases(bundled)).toBe(bundled)
        expect(mergeReleases(bundled, [])).toBe(bundled)
    })

    it("drops feed entries it cannot render", () => {
        const merged = mergeReleases(bundled, [
            {id: "v0.129.0"},
            "v0.130.0",
            null,
            release("latest"),
            release("v0.131.0", {features: []}),
        ])
        expect(merged).toBe(bundled)
    })

    it("drops a release with a bad item or an oversized body", () => {
        const feature = release("v0.129.0").features[0]
        const merged = mergeReleases(bundled, [
            release("v0.129.0", {fixes: [null as never]}),
            release("v0.129.1", {improvements: [{area: "x"} as never]}),
            release("v0.129.4", {features: [{...feature, body: "x".repeat(20_001)}]}),
            release("v0.129.5", {features: [{...feature, streamVideoId: "../x"}]}),
            release("v0.130.0"),
        ])
        expect(merged.map((r) => r.id)).toEqual(["v0.130.0", "v0.127.3", "v0.127.2"])
    })

    it("keeps a release with an http link and drops only a link field that is not https", () => {
        const feature = release("v0.129.0").features[0]
        const body = "[More](http://agenta.ai) ![i](http://agenta.ai/i.png)"
        const merged = mergeReleases(bundled, [
            release("v0.129.3", {features: [{...feature, link: "http://agenta.ai"}]}),
            release("v0.129.2", {features: [{...feature, link: "javascript:alert(1)"}]}),
            release("v0.129.6", {features: [{...feature, body}]}),
            release("v0.129.8", {fixes: [{area: "x", text: "See http://agenta.ai"}]}),
        ])
        expect(merged.map((r) => r.id)).toEqual([
            "v0.129.8",
            "v0.129.6",
            "v0.129.3",
            "v0.129.2",
            "v0.127.3",
            "v0.127.2",
        ])
        expect(merged[2].features[0]).not.toHaveProperty("link")
        expect(merged[3].features[0]).not.toHaveProperty("link")
        expect(merged[1].features[0]).toEqual({...feature, body})
        expect(merged[0].fixes[0].text).toBe("See http://agenta.ai")
    })

    it("keeps a release with a cover this build cannot draw and drops only the cover", () => {
        const feature = release("v0.129.0").features[0]
        const merged = mergeReleases(bundled, [
            release("v0.129.4", {
                features: [
                    {...feature, cover: "unknown" as unknown as Release["features"][0]["cover"]},
                ],
            }),
            release("v0.129.3", {features: [{...feature, cover: "models"}]}),
        ])
        expect(merged.map((r) => r.id)).toEqual(["v0.129.4", "v0.129.3", "v0.127.3", "v0.127.2"])
        expect(merged[0].features[0]).not.toHaveProperty("cover")
        expect(merged[1].features[0].cover).toBe("models")
    })

    it("keeps a release whose text names a script scheme or has a character reference", () => {
        const feature = release("v0.129.0").features[0]
        const merged = mergeReleases(bundled, [
            release("v0.129.7", {fixes: [{area: "x", text: "[x](javascript:alert(1))"}]}),
            release("v0.129.8", {features: [{...feature, body: "[More](http&#58;//agenta.ai)"}]}),
            release("v0.129.9", {features: [{...feature, body: "Read the file: it&#39;s short"}]}),
        ])
        expect(merged.map((r) => r.id)).toEqual([
            "v0.129.9",
            "v0.129.8",
            "v0.129.7",
            "v0.127.3",
            "v0.127.2",
        ])
    })

    it("still raises the security warning for a security release with a bad link", () => {
        const feature = release("v0.129.0").features[0]
        const merged = mergeReleases(bundled, [
            release("v0.129.0", {
                securityFix: true,
                features: [{...feature, body: "[Notes](http://agenta.ai)", link: "http://x"}],
            }),
        ])
        expect(latestSecurityRelease(merged, "v0.127.3")?.id).toBe("v0.129.0")
    })
})

describe("mergeReleases upgradeNotesLink", () => {
    it("keeps an https link to the extra upgrade steps", () => {
        const link = "https://agenta.ai/docs/self-host/upgrading#upgrading-to-01270"
        const merged = mergeReleases([], [release("v0.127.0", {upgradeNotesLink: link})])
        expect(merged[0]?.upgradeNotesLink).toBe(link)
    })

    it("drops a link that is not https but keeps the release", () => {
        const merged = mergeReleases(
            [],
            [release("v0.127.0", {upgradeNotesLink: "javascript:alert(1)"})],
        )
        expect(merged.map((r) => r.id)).toEqual(["v0.127.0"])
        expect(merged[0]).not.toHaveProperty("upgradeNotesLink")
    })

    it("drops a release whose link is not text", () => {
        const bad = {...release("v0.127.0"), upgradeNotesLink: 42}
        expect(mergeReleases([], [bad])).toEqual([])
    })
})

describe("newerReleases", () => {
    const releases = [release("v0.128.1"), release("v0.128.0"), release("v0.127.3")]

    it("lists the releases above the running version", () => {
        expect(newerReleases(releases, "v0.127.3").map((r) => r.id)).toEqual([
            "v0.128.1",
            "v0.128.0",
        ])
    })

    it("lists nothing on the newest version (cloud)", () => {
        expect(newerReleases(releases, "v0.128.1")).toEqual([])
    })

    it("lists nothing when the version is unknown (route off or failed)", () => {
        expect(newerReleases(releases, null)).toEqual([])
        expect(newerReleases(releases, "unknown")).toEqual([])
    })
})

describe("latestSecurityRelease", () => {
    const releases = [
        release("v0.129.0"),
        release("v0.128.2", {securityFix: true}),
        release("v0.128.0", {securityFix: true}),
        release("v0.127.0"),
    ]

    it("names the newest security release the running version lacks", () => {
        expect(latestSecurityRelease(releases, "v0.127.0")?.id).toBe("v0.128.2")
        expect(latestSecurityRelease(releases, "v0.128.1")?.id).toBe("v0.128.2")
    })

    it("is null once the running version has the fix", () => {
        expect(latestSecurityRelease(releases, "v0.128.2")).toBeNull()
        expect(latestSecurityRelease(releases, "v0.129.0")).toBeNull()
    })

    it("is null when the version is unknown", () => {
        expect(latestSecurityRelease(releases, null)).toBeNull()
    })
})

describe("updateSize", () => {
    // The not-installed versions of `releases` above `running`, as the app computes them.
    const size = (releases: Release[], running: string | null) =>
        updateSize(newerVersions(releases, running), running)

    it("is minor when a newer minor exists", () => {
        expect(size([release("v0.131.0"), release("v0.130.0")], "v0.129.4")).toBe("minor")
    })

    it("is minor when only the newest release is a newer minor", () => {
        expect(size([release("v0.131.0"), release("v0.130.2")], "v0.130.1")).toBe("minor")
    })

    it("is minor when the newest version is a patch of a newer minor", () => {
        expect(size([release("v0.132.0", {patches: ["v0.132.1"]})], "v0.131.3")).toBe("minor")
    })

    it("is minor across a major", () => {
        expect(size([release("v1.0.0")], "v0.131.2")).toBe("minor")
    })

    it("is patch when only patches are not installed", () => {
        expect(size([release("v0.131.2"), release("v0.131.1")], "v0.131.0")).toBe("patch")
        expect(size([release("v0.131.0", {patches: ["v0.131.1"]})], "v0.131.0")).toBe("patch")
    })

    it("is security when any not-installed release has a security fix, whatever the size", () => {
        expect(
            size([release("v0.131.2"), release("v0.131.1", {securityFix: true})], "v0.131.0"),
        ).toBe("security")
        expect(
            size([release("v0.131.0"), release("v0.130.1", {securityFix: true})], "v0.129.0"),
        ).toBe("security")
    })

    it("is not security for a patch folded into a release with a security fix", () => {
        const versions = newerVersions(
            [release("v0.131.0", {securityFix: true, patches: ["v0.131.1"]})],
            "v0.131.0",
        )
        expect(updateSize(versions, "v0.131.0")).toBe("patch")
    })

    it("is null when not behind or the version is unknown", () => {
        expect(updateSize([], "v0.131.0")).toBeNull()
        expect(size([release("v0.131.0")], null)).toBeNull()
        expect(size([release("v0.131.0")], "unknown")).toBeNull()
    })
})

describe("newerVersions", () => {
    const minor = release("v0.132.0", {patches: ["v0.132.2", "v0.132.1"]})

    it("lists the patches of the running minor, each with that minor", () => {
        const versions = newerVersions([minor], "v0.132.0")
        expect(versions.map(({version}) => version)).toEqual(["v0.132.2", "v0.132.1"])
        expect(versions.every(({release}) => release === minor)).toBe(true)
    })

    it("lists a newer minor and its patches, newest first", () => {
        const versions = newerVersions([minor, release("v0.131.3")], "v0.131.3")
        expect(versions.map(({version}) => version)).toEqual(["v0.132.2", "v0.132.1", "v0.132.0"])
    })

    it("is empty when up to date or the version is unknown", () => {
        expect(newerVersions([minor], "v0.132.2")).toEqual([])
        expect(newerVersions([minor], null)).toEqual([])
        expect(newerVersions([minor], "unknown")).toEqual([])
    })
})

describe("newerVersions with a version listed twice", () => {
    it("pairs a version that has its own entry with that entry", () => {
        const security = release("v0.132.2", {securityFix: true})
        const minor = release("v0.132.0", {patches: ["v0.132.2", "v0.132.1"]})
        const versions = newerVersions([security, minor], "v0.132.0")
        expect(versions.map(({version}) => version)).toEqual(["v0.132.2", "v0.132.1"])
        expect(versions[0]?.release).toBe(security)
    })

    it("counts a patch listed by two releases once", () => {
        const versions = newerVersions(
            [
                release("v0.132.0", {patches: ["v0.132.1"]}),
                release("v0.131.0", {patches: ["v0.132.1"]}),
            ],
            "v0.132.0",
        )
        expect(versions.map(({version}) => version)).toEqual(["v0.132.1"])
        expect(versions[0]?.release.id).toBe("v0.132.0")
    })
})

describe("newestVersion and isLaterPatch", () => {
    it("takes the highest of the id and the patches", () => {
        expect(newestVersion(release("v0.132.0"))).toBe("v0.132.0")
        expect(newestVersion(release("v0.132.0", {patches: ["v0.132.9", "v0.132.10"]}))).toBe(
            "v0.132.10",
        )
    })

    it("accepts only a higher patch of the same minor", () => {
        const minor = release("v0.132.0")
        expect(isLaterPatch("v0.132.1", minor)).toBe(true)
        expect(isLaterPatch("v0.132.0", minor)).toBe(false)
        expect(isLaterPatch("v0.133.1", minor)).toBe(false)
        expect(isLaterPatch("v1.132.1", minor)).toBe(false)
        expect(isLaterPatch("0.132.1", minor)).toBe(false)
        expect(isLaterPatch(1, minor)).toBe(false)
    })
})

describe("mergeReleases patches", () => {
    const fix = {area: "Chat", text: "A fix", since: "v0.132.1"}

    it("uses the feed copy when it names a newer patch", () => {
        const bundled = [release("v0.132.0")]
        const feedCopy = release("v0.132.0", {patches: ["v0.132.1"], fixes: [fix]})
        const merged = mergeReleases(bundled, [feedCopy])
        expect(merged).toHaveLength(1)
        expect(merged[0].patches).toEqual(["v0.132.1"])
        expect(merged[0].fixes).toEqual([fix])
    })

    it("keeps the bundled copy when the feed lags behind the image", () => {
        const bundled = [release("v0.132.0", {patches: ["v0.132.2", "v0.132.1"]})]
        const merged = mergeReleases(bundled, [release("v0.132.0", {patches: ["v0.132.1"]})])
        expect(merged).toBe(bundled)
    })

    it("keeps the bundled security flag when the feed copy names a newer patch", () => {
        const bundled = [release("v0.131.0", {securityFix: true})]
        const merged = mergeReleases(bundled, [release("v0.131.0", {patches: ["v0.131.1"]})])
        expect(merged[0].patches).toEqual(["v0.131.1"])
        expect(latestSecurityRelease(merged, "v0.130.5")?.id).toBe("v0.131.0")
    })

    it("drops patches of another minor and keeps the release", () => {
        const merged = mergeReleases([], [release("v0.132.0", {patches: ["v0.133.1"]})])
        expect(merged.map((r) => r.id)).toEqual(["v0.132.0"])
        expect(merged[0]).not.toHaveProperty("patches")
    })

    it("drops a patches list over 50 and keeps the release", () => {
        const patches = Array.from({length: 51}, (_, i) => `v0.132.${i + 1}`)
        const merged = mergeReleases([], [release("v0.132.0", {patches})])
        expect(merged[0]).not.toHaveProperty("patches")
    })

    it("drops a since that is not a version and keeps the line", () => {
        const merged = mergeReleases(
            [],
            [release("v0.132.0", {fixes: [{area: "Chat", text: "A fix", since: "soon"}]})],
        )
        expect(merged[0].fixes).toEqual([{area: "Chat", text: "A fix"}])
    })
})

describe("noticeApplies", () => {
    it("shows a notice with no filters everywhere", () => {
        expect(noticeApplies(notice(), instance)).toBe(true)
    })

    it("hides a notice outside its version range", () => {
        expect(noticeApplies(notice({minVersion: "v0.128.6"}), instance)).toBe(false)
        expect(noticeApplies(notice({maxVersion: "v0.128.4"}), instance)).toBe(false)
    })

    it("shows a notice inside its inclusive version range", () => {
        expect(
            noticeApplies(notice({minVersion: "v0.128.5", maxVersion: "v0.128.5"}), instance),
        ).toBe(true)
    })

    it("hides a version-bound notice when the version is unknown", () => {
        expect(noticeApplies(notice({minVersion: "v0.1.0"}), {...instance, version: null})).toBe(
            false,
        )
    })

    it("matches editions", () => {
        expect(noticeApplies(notice({editions: ["ee"]}), instance)).toBe(false)
        expect(noticeApplies(notice({editions: ["oss", "ee"]}), instance)).toBe(true)
    })
})

describe("parseNotices", () => {
    it("keeps well-formed notices and drops the rest", () => {
        const good = notice()
        expect(
            parseNotices([
                good,
                {...good, severity: "critical"},
                {...good, link: "javascript:alert(1)"},
                {...good, minVersion: "0.1"},
                "notice",
            ]),
        ).toEqual([good])
    })
})

describe("isSnoozeActive", () => {
    const now = 1_800_000_000_000

    it("stays closed for seven days after it was closed", () => {
        const stored = {id: "v0.128.2", at: now - SECURITY_WARNING_SNOOZE_MS + 1}
        expect(isSnoozeActive({stored, releaseId: "v0.128.2", now})).toBe(true)
    })

    it("comes back after seven days", () => {
        const stored = {id: "v0.128.2", at: now - SECURITY_WARNING_SNOOZE_MS}
        expect(isSnoozeActive({stored, releaseId: "v0.128.2", now})).toBe(false)
    })

    it("shows at once for a newer security release", () => {
        const stored = {id: "v0.128.2", at: now}
        expect(isSnoozeActive({stored, releaseId: "v0.129.1", now})).toBe(false)
    })

    it("shows when nothing or garbage is stored", () => {
        expect(isSnoozeActive({stored: null, releaseId: "v0.128.2", now})).toBe(false)
        expect(isSnoozeActive({stored: "x", releaseId: "v0.128.2", now})).toBe(false)
    })
})
