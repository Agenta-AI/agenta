/** @vitest-environment jsdom */
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    dataUriToObjectUrl,
    extractDataUriMimeType,
    isBase64,
    isSafeAttachmentMimeType,
    sanitizeDataWithBlobUrls,
} from "../../src/utils"
import {
    FALLBACK_ATTACHMENT_MIME_TYPE,
    SAFE_ATTACHMENT_MIME_TYPES,
    resolveSafeAttachmentMimeType,
} from "../../src/utils/dataUri"

const PAYLOAD_BASE64 = Buffer.from("sample payload").toString("base64")

describe("isSafeAttachmentMimeType", () => {
    it.each([
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "application/pdf",
        "text/plain",
        "application/json",
        "IMAGE/PNG",
        "Application/PDF",
        "text/plain;charset=utf-8",
        "TEXT/PLAIN; charset=UTF-8",
        "  application/json ; charset=utf-8 ",
    ])("returns true for allowlisted MIME type %j", (mimeType) => {
        expect(isSafeAttachmentMimeType(mimeType)).toBe(true)
    })

    it.each([
        "text/html",
        "image/svg+xml",
        "application/xhtml+xml",
        "text/xml",
        "application/xml",
        "TEXT/HTML",
        "TEXT/HTML;charset=utf-8",
        "Image/SVG+XML; charset=utf-8",
        "application/javascript",
        "application/octet-stream",
        "",
        "   ",
        undefined,
        null,
    ])("returns false for non-allowlisted MIME type %j", (mimeType) => {
        expect(isSafeAttachmentMimeType(mimeType)).toBe(false)
    })

    it("contains the exact set of inert types", () => {
        expect(Array.from(SAFE_ATTACHMENT_MIME_TYPES).sort()).toEqual([
            "application/json",
            "application/pdf",
            "image/gif",
            "image/jpeg",
            "image/png",
            "image/webp",
            "text/plain",
        ])
    })
})

describe("extractDataUriMimeType & resolveSafeAttachmentMimeType", () => {
    it("extracts normalized MIME types from data URIs", () => {
        expect(extractDataUriMimeType(`data:application/pdf;base64,${PAYLOAD_BASE64}`)).toBe(
            "application/pdf",
        )
        expect(
            extractDataUriMimeType(`DATA:TEXT/HTML;charset=utf-8;base64,${PAYLOAD_BASE64}`),
        ).toBe("text/html")
        expect(extractDataUriMimeType(`data:;base64,${PAYLOAD_BASE64}`)).toBe("")
        expect(extractDataUriMimeType("https://example.test/file.pdf")).toBe("")
    })

    it("resolves safe types and falls back to application/octet-stream", () => {
        expect(resolveSafeAttachmentMimeType("TEXT/PLAIN;charset=utf-8")).toBe("text/plain")
        expect(resolveSafeAttachmentMimeType("TEXT/HTML;charset=utf-8")).toBe(
            FALLBACK_ATTACHMENT_MIME_TYPE,
        )
    })
})

describe("isBase64", () => {
    it("matches case-insensitive base64 data URIs", () => {
        expect(isBase64(`data:application/pdf;base64,${PAYLOAD_BASE64}`)).toBe(true)
        expect(isBase64(`DATA:TEXT/HTML;charset=utf-8;BASE64,${PAYLOAD_BASE64}`)).toBe(true)
        expect(isBase64("https://example.test/file.pdf")).toBe(false)
        expect(isBase64("data:text/plain,hello")).toBe(false)
    })
})

describe("dataUriToObjectUrl", () => {
    afterEach(() => {
        vi.restoreAllMocks()
    })

    const createUrlCapturingBlob = (dataUri: string): {url: string; blob: Blob} => {
        let capturedBlob: Blob | undefined
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            capturedBlob = obj as Blob
            return `blob:${window.location.origin}/mock-id`
        })

        const url = dataUriToObjectUrl(dataUri)
        expect(capturedBlob).toBeInstanceOf(Blob)
        return {url, blob: capturedBlob!}
    }

    it.each([
        ["image/png", "image/png"],
        ["image/jpeg", "image/jpeg"],
        ["image/gif", "image/gif"],
        ["image/webp", "image/webp"],
        ["application/pdf", "application/pdf"],
        ["text/plain", "text/plain"],
        ["application/json", "application/json"],
        ["IMAGE/PNG", "image/png"],
        ["Application/PDF", "application/pdf"],
        ["text/plain;charset=utf-8", "text/plain;charset=utf-8"],
        ["TEXT/PLAIN; Charset=UTF-16LE", "text/plain;charset=utf-16le"],
        ['text/plain;charset="iso-8859-1"', "text/plain;charset=iso-8859-1"],
        ["text/plain;charset=<bad>", "text/plain"],
        ["application/json; charset=UTF-8", "application/json"],
    ])("preserves allowlisted MIME type %s as %s", (declaredType, expectedType) => {
        const {url, blob} = createUrlCapturingBlob(`data:${declaredType};base64,${PAYLOAD_BASE64}`)

        expect(url).toBe(`blob:${window.location.origin}/mock-id`)
        expect(blob.type).toBe(expectedType)
    })

    it.each([
        "text/html",
        "image/svg+xml",
        "application/xhtml+xml",
        "text/xml",
        "application/xml",
        "TEXT/HTML",
        "TEXT/HTML;charset=utf-8",
        "Image/SVG+XML; charset=utf-8",
        "application/javascript",
        "",
    ])("downgrades non-allowlisted MIME type %j to application/octet-stream", (declaredType) => {
        const {url, blob} = createUrlCapturingBlob(`data:${declaredType};base64,${PAYLOAD_BASE64}`)

        expect(url).toBe(`blob:${window.location.origin}/mock-id`)
        expect(blob.type).toBe("application/octet-stream")
    })

    it("handles uppercase scheme and base64 token", () => {
        const {url, blob} = createUrlCapturingBlob(
            `DATA:TEXT/HTML;charset=utf-8;BASE64,${PAYLOAD_BASE64}`,
        )

        expect(url).toBe(`blob:${window.location.origin}/mock-id`)
        expect(blob.type).toBe("application/octet-stream")
    })

    it("returns non-base64 strings unchanged", () => {
        const spy = vi.spyOn(URL, "createObjectURL")
        expect(dataUriToObjectUrl("https://example.test/report.pdf")).toBe(
            "https://example.test/report.pdf",
        )
        expect(spy).not.toHaveBeenCalled()
    })
})

describe("sanitizeDataWithBlobUrls", () => {
    afterEach(() => {
        vi.restoreAllMocks()
    })

    it("records application/octet-stream mimeType when data URI is non-allowlisted even if format claims application/pdf", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:${window.location.origin}/${createdBlobs.length}`
        })

        const payload = {
            attachments: [
                {
                    filename: "report.pdf",
                    format: "application/pdf",
                    file_data: `data:text/html;base64,${PAYLOAD_BASE64}`,
                },
            ],
        }

        const result = sanitizeDataWithBlobUrls(payload)

        expect(createdBlobs).toHaveLength(1)
        expect(createdBlobs[0].type).toBe("application/octet-stream")
        expect(result.fileAttachments).toEqual([
            {
                filename: "report.pdf",
                format: "application/pdf",
                mimeType: "application/octet-stream",
                size: undefined,
                data: `blob:${window.location.origin}/1`,
            },
        ])
    })

    it("records allowlisted mimeType from data URI when format is omitted", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:${window.location.origin}/${createdBlobs.length}`
        })

        const payload = {
            attachments: [
                {
                    filename: "manual.pdf",
                    file_data: `data:application/pdf;base64,${PAYLOAD_BASE64}`,
                },
            ],
        }

        const result = sanitizeDataWithBlobUrls(payload)

        expect(createdBlobs).toHaveLength(1)
        expect(createdBlobs[0].type).toBe("application/pdf")
        expect(result.fileAttachments[0]?.mimeType).toBe("application/pdf")
    })

    it("falls back to declared format for remote file URLs", () => {
        const payload = {
            attachments: [
                {
                    filename: "remote.pdf",
                    format: "application/pdf",
                    file_id: "https://example.test/remote.pdf",
                },
            ],
        }

        const result = sanitizeDataWithBlobUrls(payload)

        expect(result.fileAttachments[0]?.mimeType).toBe("application/pdf")
    })
})
