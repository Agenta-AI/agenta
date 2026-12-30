/** @vitest-environment jsdom */
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {EditorProvider, MarkdownToolbar} from "../../src/editor"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const labelsAt = async (width: number, variant?: "document" | "field") => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            constructor(private report: (entries: {contentRect: {width: number}}[]) => void) {}
            observe() {
                this.report([{contentRect: {width}}])
            }
            unobserve() {}
            disconnect() {}
        },
    )
    render(
        <EditorProvider id={`toolbar-${width}`} codeOnly={false} showToolbar={false}>
            <MarkdownToolbar variant={variant} />
        </EditorProvider>,
    )
    await screen.findByRole("button", {name: "Link"})
    return screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"))
}

describe("MarkdownToolbar", () => {
    it("has the text styles in one menu, and each style as a button when there is room", async () => {
        expect(await labelsAt(400)).toContain("Text style")
        cleanup()
        const wide = await labelsAt(900)
        expect(wide).not.toContain("Text style")
        expect(wide).toEqual(expect.arrayContaining(["Bold", "Numbered list", "Link"]))
    })

    it("has one formatting menu, a list, a link and a table in a narrow pane", async () => {
        expect(await labelsAt(300)).toEqual(["Formatting", "Bulleted list", "Link", "Insert table"])
        cleanup()
        expect(await labelsAt(180)).toEqual(["Formatting", "Link"])
    })

    it("in a form field has six tools, and the others behind one menu", async () => {
        expect(await labelsAt(400, "field")).toEqual([
            "Bold",
            "Italic",
            "Bulleted list",
            "Numbered list",
            "Link",
            "Inline code",
            "Formatting",
        ])
    })
})
