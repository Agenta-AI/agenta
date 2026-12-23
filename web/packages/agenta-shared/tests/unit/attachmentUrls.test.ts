/** @vitest-environment jsdom */
import {describe, expect, it} from "vitest"

import {
    isOwnBlobUrl,
    isSafeAttachmentUrl,
    sanitizeDataWithBlobUrls,
} from "../../src/utils/attachments"

describe("isSafeAttachmentUrl", () => {
    it.each(["https://example.test/a.pdf", "http://example.test/a.pdf"])("allows %s", (value) =>
        expect(isSafeAttachmentUrl(value)).toBe(true),
    )

    it.each([
        "javascript:alert(1)",
        "java\tscript:alert(1)",
        " JavaScript:alert(1)",
        "vbscript:msgbox(1)",
        "data:text/html,<b>x</b>",
        "blob:https://example.test/1",
        "blob:javascript:alert(1)",
        "//example.test/a",
        "\\\\example.test/a",
        "/api/projects",
        "../a",
        "file-abc123",
        "&#106;avascript:alert(1)",
        " https://example.test/a",
        "\u00a0https://example.test/a",
    ])("refuses %s", (value) => expect(isSafeAttachmentUrl(value)).toBe(false))
})

describe("isOwnBlobUrl", () => {
    it("accepts only blob URLs of this origin", () => {
        expect(isOwnBlobUrl(`blob:${window.location.origin}/1`)).toBe(true)
        expect(isOwnBlobUrl("blob:https://other.test/1")).toBe(false)
        expect(isOwnBlobUrl("blob:javascript:alert(1)")).toBe(false)
    })
})

describe("sanitizeDataWithBlobUrls", () => {
    it("drops a data URI that does not decode", () => {
        const {fileAttachments} = sanitizeDataWithBlobUrls({
            attachments: [
                {filename: "x.pdf", file_data: "data:application/pdf;base64,%3Cscript%3E"},
            ],
        })
        expect(fileAttachments).toEqual([])
    })

    it("keeps image links with http or https only", () => {
        const {imageAttachments} = sanitizeDataWithBlobUrls({
            image_url: {url: "javascript:alert(1)"},
        })
        expect(imageAttachments).toEqual([])
    })
})

describe("links from trace data", () => {
    it.each(["https:/api/projects", "https:api/projects", "http:/x", "HTTPS:\\\\x"])(
        "refuses the same-scheme relative link %s",
        (value) => expect(isSafeAttachmentUrl(value)).toBe(false),
    )

    it("uses the inline data when the file id is an opaque provider id", () => {
        const {fileAttachments} = sanitizeDataWithBlobUrls({
            attachments: [
                {
                    filename: "a.txt",
                    file_id: "file-abc123",
                    file_data: "https://example.test/a.txt",
                },
            ],
        })
        expect(fileAttachments.map((f) => f.data)).toEqual(["https://example.test/a.txt"])
    })

    it("refuses a same-origin blob link that comes from the trace", () => {
        const {imageAttachments} = sanitizeDataWithBlobUrls({
            image_url: {url: `blob:${window.location.origin}/planted`},
        })
        expect(imageAttachments).toEqual([])
    })
})
