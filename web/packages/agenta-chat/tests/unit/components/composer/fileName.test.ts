import {describe, expect, it} from "vitest"

import {fileKindLabel, truncateFileName} from "../../../../src/assets/fileName"

describe("a file card's name", () => {
    it("cuts the base to 21 characters and keeps the extension", () => {
        expect(truncateFileName("quarterly-financial-report-final-v3.pdf", 21)).toBe(
            "quarterly-financial-r….pdf",
        )
    })

    it("leaves a short name alone", () => {
        expect(truncateFileName("notes.md", 21)).toBe("notes.md")
    })

    it("cuts a name with no extension", () => {
        expect(truncateFileName("a".repeat(30), 21)).toBe(`${"a".repeat(21)}…`)
    })

    it("names the kind from the extension, else the media type", () => {
        expect(fileKindLabel("deck.pdf", "application/pdf")).toBe("PDF")
        expect(fileKindLabel("photo", "image/png")).toBe("PNG")
        expect(fileKindLabel("blob", "")).toBe("FILE")
    })
})
