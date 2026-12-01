import {describe, expect, it} from "vitest"

import {checkReleases, parseEntry} from "../../scripts/parse-entry.mjs"

const entry = (frontmatter: string, body = "Summary text.") =>
    [
        "---",
        'title: "A title"',
        "slug: a-slug",
        "date: 2026-11-24",
        "tags: [v0.131.0]",
        frontmatter,
        "---",
        "",
        "<Summary>",
        "",
        body,
        "",
        "</Summary>",
        "",
    ]
        .filter((line) => line !== "")
        .join("\n")

describe("parseEntry cover", () => {
    it("reads a known cover into the feature", () => {
        const parsed = parseEntry(entry("cover: builder"), "a.mdx")
        expect(parsed?.feature.cover).toBe("builder")
    })

    it("leaves the cover out when the entry has none", () => {
        const parsed = parseEntry(entry(""), "a.mdx")
        expect(parsed?.feature).not.toHaveProperty("cover")
    })

    it("fails on an unknown cover", () => {
        expect(() => parseEntry(entry("cover: poster"), "a.mdx")).toThrow(/cover must be one of/)
    })

    it("drops the cover when the entry has a demo video", () => {
        const parsed = parseEntry(
            entry("cover: models", '<Stream src="0123456789abcdef0123456789abcdef" />'),
            "a.mdx",
        )
        expect(parsed?.feature.streamVideoId).toBe("0123456789abcdef0123456789abcdef")
        expect(parsed?.feature).not.toHaveProperty("cover")
    })
})

describe("parseEntry upgrade_notes", () => {
    it("makes a docs path absolute", () => {
        const parsed = parseEntry(entry("upgrade_notes: /self-host/upgrading#steps"), "a.mdx")
        expect(parsed?.upgradeNotesLink).toBe("https://agenta.ai/docs/self-host/upgrading#steps")
    })

    it("keeps an https link", () => {
        const parsed = parseEntry(entry("upgrade_notes: https://example.com/steps"), "a.mdx")
        expect(parsed?.upgradeNotesLink).toBe("https://example.com/steps")
    })

    it("leaves the field out when the entry has none", () => {
        expect(parseEntry(entry(""), "a.mdx")).not.toHaveProperty("upgradeNotesLink")
    })

    it("fails on a link that is not https", () => {
        expect(() => parseEntry(entry("upgrade_notes: http://example.com"), "a.mdx")).toThrow(
            /upgrade_notes/,
        )
    })
})

describe("parseEntry patches and since", () => {
    const withPatches = (lines: string) =>
        entry(["patches: [v0.131.1, v0.131.2]", "fixes:", lines].join("\n"))

    it("reads patches newest first and keeps since on a line", () => {
        const parsed = parseEntry(
            withPatches("  - area: Chat\n    text: A fix\n    since: v0.131.1"),
            "a.mdx",
        )
        expect(parsed?.patches).toEqual(["v0.131.2", "v0.131.1"])
        expect(parsed?.fixes).toEqual([{area: "Chat", text: "A fix", since: "v0.131.1"}])
    })

    it("leaves since out of a line that has none", () => {
        const parsed = parseEntry(withPatches("  - area: Chat\n    text: A fix"), "a.mdx")
        expect(parsed?.fixes[0]).not.toHaveProperty("since")
    })

    it("has no patches when the entry lists none", () => {
        expect(parseEntry(entry(""), "a.mdx")?.patches).toEqual([])
    })

    it("fails on a patch of another minor", () => {
        expect(() => parseEntry(entry("patches: [v0.132.1]"), "a.mdx")).toThrow(
            /a\.mdx: patches must list later patches/,
        )
    })

    it("fails on a patch version that is not written plainly", () => {
        expect(() => parseEntry(entry("patches: [v00.131.1]"), "a.mdx")).toThrow(
            /a\.mdx: patches must list later patches of v0\.131\.0, written like/,
        )
        expect(() =>
            parseEntry(
                withPatches("  - area: Chat\n    text: A fix\n    since: v0.131.01"),
                "a.mdx",
            ),
        ).toThrow(/a\.mdx: every since in fixes must be listed in patches/)
    })

    it("fails on a since of another minor", () => {
        expect(() =>
            parseEntry(
                withPatches("  - area: Chat\n    text: A fix\n    since: v0.132.1"),
                "a.mdx",
            ),
        ).toThrow(/a\.mdx: every since in fixes must be listed in patches/)
    })

    it("fails on a since that patches does not list", () => {
        expect(() =>
            parseEntry(
                entry("fixes:\n  - area: Chat\n    text: A fix\n    since: v0.131.1"),
                "a.mdx",
            ),
        ).toThrow(/must be listed in patches/)
    })
})

describe("checkReleases", () => {
    const release = (id: string, extra: Record<string, unknown> = {}) => ({
        id,
        features: [{}],
        improvements: [],
        fixes: [],
        ...extra,
    })
    const entries = [{version: "v0.131.0", file: "a.mdx", patches: []}]

    it("passes releases that follow the rules", () => {
        expect(() =>
            checkReleases([release("v0.131.0", {patches: ["v0.131.1"]})], entries),
        ).not.toThrow()
    })

    it("fails when a patch is the version tag of another entry", () => {
        expect(() =>
            checkReleases(
                [
                    release("v0.131.2", {securityFix: true}),
                    release("v0.131.0", {patches: ["v0.131.2"]}),
                ],
                entries,
            ),
        ).toThrow(/a\.mdx: v0\.131\.2 has its own entry/)
    })

    it("fails when two entries list the same patch", () => {
        const twice = [
            {version: "v0.131.0", file: "a.mdx", patches: ["v0.131.1"]},
            {version: "v0.131.0", file: "b.mdx", patches: ["v0.131.1"]},
        ]
        expect(() => checkReleases([release("v0.131.0", {patches: ["v0.131.1"]})], twice)).toThrow(
            /b\.mdx: v0\.131\.1 is already listed by a\.mdx/,
        )
    })

    it("fails when a merged list has more than 50 items", () => {
        const improvements = Array.from({length: 51}, () => ({area: "Chat", text: "A line"}))
        expect(() => checkReleases([release("v0.131.0", {improvements})], entries)).toThrow(
            /more than 50 improvements/,
        )
    })
})
