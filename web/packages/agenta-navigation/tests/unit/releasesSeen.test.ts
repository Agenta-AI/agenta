import {describe, expect, it} from "vitest"

import type {Release} from "../../src/releases"
import {computeUnseenReleases} from "../../src/releases/seen"

const release = (id: string, entryIds: string[] = [id]): Release => ({
    id,
    date: "2026-01-01",
    features: entryIds.map((entryId) => ({id: entryId, title: entryId, body: "", link: ""})),
    improvements: [],
    fixes: [],
})

describe("computeUnseenReleases", () => {
    const shipped = [release("v0.3.0", ["c"]), release("v0.2.0", ["b"]), release("v0.1.0", ["a"])]

    it("shows nothing on the first visit (nothing stored yet)", () => {
        expect(computeUnseenReleases({releases: shipped, seenIds: null})).toEqual([])
    })

    it("shows only what shipped after the seen set", () => {
        expect(computeUnseenReleases({releases: shipped, seenIds: ["b", "a"]})).toEqual([
            shipped[0],
        ])
    })

    it("shows nothing when everything is seen", () => {
        expect(computeUnseenReleases({releases: shipped, seenIds: ["c", "b", "a"]})).toEqual([])
    })

    it("handles a curated (not date-sorted) list: position does not decide newness", () => {
        // "mid" is inserted between seen entries — a pointer model would hide it.
        const curated = [
            release("v0.3.0", ["b"]),
            release("v0.2.0", ["mid"]),
            release("v0.1.0", ["a"]),
        ]
        expect(computeUnseenReleases({releases: curated, seenIds: ["b", "a"]})).toEqual([
            curated[1],
        ])
    })

    it("shows a seen version again when a new entry joins it", () => {
        const grown = [release("v0.2.0", ["a", "b"])]
        expect(computeUnseenReleases({releases: grown, seenIds: ["a"]})).toEqual(grown)
    })

    it("does not count a patch or a security entry on a patch as new", () => {
        const releases = [release("v0.132.2", ["security"]), release("v0.132.0", ["minor"])]
        expect(computeUnseenReleases({releases, seenIds: ["minor"]})).toEqual([])
        expect(computeUnseenReleases({releases, seenIds: []})).toEqual([releases[1]])
    })
})
