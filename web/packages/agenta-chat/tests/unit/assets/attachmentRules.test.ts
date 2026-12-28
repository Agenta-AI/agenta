import {describe, expect, it} from "vitest"

import {
    type AttachmentLimits,
    DEFAULT_ATTACHMENT_LIMITS,
    describeAccepted,
    exceedsAttachmentLimit,
    formatBytes,
    validateIncoming,
} from "../../../src/assets/attachmentRules"

const makeFile = (name: string, type: string, size: number): File =>
    new File([new Uint8Array(size)], name, {type})

describe("formatBytes", () => {
    it("formats sub-KB sizes in bytes", () => {
        expect(formatBytes(512)).toBe("512 B")
    })

    it("formats sub-MB sizes in KB", () => {
        expect(formatBytes(820 * 1024)).toBe("820 KB")
    })

    it("formats MB-scale sizes with one decimal", () => {
        expect(formatBytes(4.2 * 1024 * 1024)).toBe("4.2 MB")
    })
})

describe("validateIncoming", () => {
    it("accepts a file within limits", () => {
        const file = makeFile("a.png", "image/png", 1024)
        const {accepted, rejections} = validateIncoming([file], 0)
        expect(accepted).toEqual([file])
        expect(rejections).toEqual([])
    })

    it("rejects a media type whose kind the limits exclude", () => {
        const limits = {
            ...DEFAULT_ATTACHMENT_LIMITS,
            kinds: ["image", "audio", "document"] as ("image" | "audio" | "document")[],
        }
        const file = makeFile("a.zip", "application/zip", 1024)
        const {accepted, rejections} = validateIncoming([file], 0, limits)
        expect(accepted).toEqual([])
        expect(rejections).toEqual([{name: "a.zip", reason: "Not supported · .zip"}])
    })

    it("rejects a file over its kind's byte limit", () => {
        const limits = {
            ...DEFAULT_ATTACHMENT_LIMITS,
            maxBytes: {...DEFAULT_ATTACHMENT_LIMITS.maxBytes, image: 100},
        }
        const file = makeFile("big.png", "image/png", 200)
        const {accepted, rejections} = validateIncoming([file], 0, limits)
        expect(accepted).toEqual([])
        expect(rejections).toEqual([{name: "big.png", reason: "Too large · limit 100 B"}])
    })

    it("rejects files once the remaining slot count is exhausted, keeping earlier ones in order", () => {
        const limits = {...DEFAULT_ATTACHMENT_LIMITS, maxCount: 2}
        const a = makeFile("a.png", "image/png", 10)
        const b = makeFile("b.png", "image/png", 10)
        const c = makeFile("c.png", "image/png", 10)
        // maxCount 2, 1 already attached → exactly 1 remaining slot: only `a` fits.
        const {accepted, rejections} = validateIncoming([a, b, c], 1, limits)
        expect(accepted).toEqual([a])
        expect(rejections).toEqual([{name: "2 more files", reason: "Limit is 2 files"}])
    })

    it("gives a folder over the count limit one rejection, not one per file", () => {
        const limits = {...DEFAULT_ATTACHMENT_LIMITS, maxCount: 100}
        const folder = Array.from({length: 1000}, (_, i) => makeFile(`${i}.png`, "image/png", 1))

        const {accepted, rejections} = validateIncoming(folder, 0, limits)

        expect(accepted).toHaveLength(100)
        expect(rejections).toEqual([{name: "900 more files", reason: "Limit is 100 files"}])
    })

    it("accounts for currentCount when computing remaining slots", () => {
        const limits = {...DEFAULT_ATTACHMENT_LIMITS, maxCount: 3}
        const a = makeFile("a.png", "image/png", 10)
        const {accepted, rejections} = validateIncoming([a], 3, limits)
        expect(accepted).toEqual([])
        expect(rejections).toEqual([{name: "a.png", reason: "Limit is 3 files"}])
    })
})

// User-visible: the composer's empty state renders this ("Images and audio · up to N files").
describe("describeAccepted", () => {
    const withKinds = (kinds: AttachmentLimits["kinds"]): AttachmentLimits => ({
        ...DEFAULT_ATTACHMENT_LIMITS,
        kinds,
    })

    it("names a single kind", () => {
        expect(describeAccepted(withKinds(["image"]))).toBe("Images")
    })

    // A two-item list takes a bare "and" — "Images, and audio" is not English.
    it("joins two kinds without a comma", () => {
        expect(describeAccepted(withKinds(["image", "audio"]))).toBe("Images and audio")
    })

    it("keeps the serial comma from three kinds up", () => {
        expect(describeAccepted(withKinds(["image", "audio", "document"]))).toBe(
            "Images, audio, and documents",
        )
        expect(describeAccepted(withKinds(["image", "audio", "document", "other"]))).toBe(
            "Images, audio, documents, and other files",
        )
    })

    it("says so when nothing is accepted", () => {
        expect(describeAccepted(withKinds([]))).toBe("No attachments")
    })
})

describe("oversized files bound for the session drive", () => {
    const limits: AttachmentLimits = {
        ...DEFAULT_ATTACHMENT_LIMITS,
        maxBytes: {...DEFAULT_ATTACHMENT_LIMITS.maxBytes, document: 100},
    }

    it("accepts a file over its cap when the host allows oversized files", () => {
        const big = makeFile("big.pdf", "application/pdf", 101)
        const {accepted, rejections} = validateIncoming([big], 0, limits, {allowOversized: true})
        expect(accepted).toEqual([big])
        expect(rejections).toEqual([])
    })

    it("still enforces the count limit and the type check", () => {
        const narrow: AttachmentLimits = {...limits, maxCount: 1, kinds: ["document"]}
        const {accepted, rejections} = validateIncoming(
            [
                makeFile("a.pdf", "application/pdf", 101),
                makeFile("b.pdf", "application/pdf", 101),
                makeFile("c.png", "image/png", 1),
            ],
            0,
            narrow,
            {allowOversized: true},
        )
        expect(accepted.map((f) => f.name)).toEqual(["a.pdf"])
        expect(rejections.map((r) => r.name)).toEqual(["c.png", "b.pdf"])
    })

    it("tells which files are over their kind's cap", () => {
        expect(exceedsAttachmentLimit(makeFile("a.pdf", "application/pdf", 101), limits)).toBe(true)
        expect(exceedsAttachmentLimit(makeFile("a.pdf", "application/pdf", 100), limits)).toBe(
            false,
        )
    })
})
