// @vitest-environment jsdom
import type {Quote} from "@agenta/shared/quotes"
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import ComposerQuotes from "../../../src/components/ComposerQuotes"

afterEach(cleanup)

const comment: Quote = {
    id: "c1",
    text: "Q3 revenue grew 40%",
    note: "Say 41%.",
    staged: true,
    stale: false,
    source: {
        kind: "preview",
        path: "deck.pptx",
        displayPath: "agent-files/deck.pptx",
        fileName: "deck.pptx",
        anchor: {
            type: "element",
            format: "presentation",
            selector: ":scope > :nth-child(3)",
            tag: "div",
            page: 3,
            point: {x: 0.5, y: 0.5},
        },
    },
}

const textQuote: Quote = {
    id: "t1",
    text: "A schedule runs one pinned revision.",
    note: "",
    staged: true,
    stale: false,
    source: {
        kind: "file",
        path: "docs/schedule.mdx",
        displayPath: "agent-files/docs/schedule.mdx",
        fileName: "schedule.mdx",
        startLine: 34,
        endLine: 36,
    },
}

describe("ComposerQuotes", () => {
    it("names each block's file and location", () => {
        render(<ComposerQuotes quotes={[comment, textQuote]} onRemove={vi.fn()} />)
        // The board sets the file and its place apart with a gap, not a dot.
        expect(screen.getByText("deck.pptx").nextElementSibling?.textContent).toBe("slide 3")
        expect(screen.getByText("schedule.mdx").nextElementSibling?.textContent).toBe("L34–L36")
    })

    it("shows a preview comment on its file from its block", () => {
        const onOpen = vi.fn()
        render(<ComposerQuotes quotes={[comment]} onRemove={vi.fn()} onOpen={onOpen} />)
        fireEvent.click(screen.getByRole("button", {name: "Show comment on the file"}))
        expect(onOpen).toHaveBeenCalledWith("c1")
    })

    it("opens nothing from a text quote's block", () => {
        const onOpen = vi.fn()
        render(<ComposerQuotes quotes={[textQuote]} onRemove={vi.fn()} onOpen={onOpen} />)
        expect(screen.queryByRole("button", {name: "Show comment on the file"})).toBeNull()
        fireEvent.click(screen.getByText("A schedule runs one pinned revision."))
        expect(onOpen).not.toHaveBeenCalled()
    })

    it("shows the note in place of the excerpt", () => {
        const replyQuote: Quote = {
            id: "m1",
            text: "The run failed on step 3.",
            note: "Why did it fail?",
            staged: true,
            stale: false,
            source: {kind: "message", messageId: "msg-1"},
        }
        render(<ComposerQuotes quotes={[replyQuote]} onRemove={vi.fn()} />)
        expect(screen.getByText("Why did it fail?")).toBeTruthy()
        expect(screen.queryByText("The run failed on step 3.")).toBeNull()
    })

    it("tags a quote whose source changed", () => {
        render(<ComposerQuotes quotes={[{...textQuote, stale: true}]} onRemove={vi.fn()} />)
        expect(screen.getByText("changed")).toBeTruthy()
    })

    it("removes a quote from its × button", () => {
        const onRemove = vi.fn()
        render(<ComposerQuotes quotes={[textQuote]} onRemove={onRemove} />)
        fireEvent.click(screen.getByRole("button", {name: "Remove the quote"}))
        expect(onRemove).toHaveBeenCalledWith("t1")
    })
})
