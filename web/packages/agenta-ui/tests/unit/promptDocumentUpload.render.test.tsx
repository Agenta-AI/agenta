// @vitest-environment jsdom
import {cleanup, render} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import PromptDocumentUpload from "../../src/patterns/presentational/attachments/PromptDocumentUpload"

const PAYLOAD_BASE64 = Buffer.from("sample payload").toString("base64")

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe("PromptDocumentUpload", () => {
    it("creates an application/pdf blob and opens inline for PDF data URIs", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:https://example.test/${createdBlobs.length}`
        })

        const {container} = render(
            <PromptDocumentUpload
                value={`data:application/pdf;base64,${PAYLOAD_BASE64}`}
                onFileChange={vi.fn()}
                onRemove={vi.fn()}
            />,
        )

        expect(createdBlobs).toHaveLength(1)
        expect(createdBlobs[0].type).toBe("application/pdf")

        const link = container.querySelector("a")
        expect(link).not.toBeNull()
        expect(link?.getAttribute("href")).toBe("blob:https://example.test/1")
        expect(link?.hasAttribute("download")).toBe(false)
    })

    it("downgrades non-allowlisted data URIs to application/octet-stream and forces download", () => {
        const createdBlobs: Blob[] = []
        vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            createdBlobs.push(obj as Blob)
            return `blob:https://example.test/${createdBlobs.length}`
        })

        const {container} = render(
            <PromptDocumentUpload
                value={`data:text/html;base64,${PAYLOAD_BASE64}`}
                onFileChange={vi.fn()}
                onRemove={vi.fn()}
            />,
        )

        expect(createdBlobs).toHaveLength(1)
        expect(createdBlobs[0].type).toBe("application/octet-stream")

        const link = container.querySelector("a")
        expect(link).not.toBeNull()
        expect(link?.getAttribute("href")).toBe("blob:https://example.test/1")
        expect(link?.hasAttribute("download")).toBe(true)
    })

    it("keeps remote https document links opening inline without download", () => {
        const {container} = render(
            <PromptDocumentUpload
                value="https://example.test/manual.pdf"
                onFileChange={vi.fn()}
                onRemove={vi.fn()}
            />,
        )

        const link = container.querySelector("a")
        expect(link).not.toBeNull()
        expect(link?.getAttribute("href")).toBe("https://example.test/manual.pdf")
        expect(link?.hasAttribute("download")).toBe(false)
    })
})
