// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import ComposerAttachments from "../../../../src/components/ComposerAttachments"
import type {StagedUpload} from "../../../../src/model"

import {stubWindow} from "./media"

afterEach(cleanup)

const pdf = new File([new Uint8Array(2_400_000)], "quarterly-financial-report-final-v3.pdf", {
    type: "application/pdf",
})
const done: StagedUpload = {uid: "a", name: pdf.name, status: "done", originFileObj: pdf}
const uploading: StagedUpload = {uid: "b", name: "notes.md", status: "uploading", percent: 42}
const failed: StagedUpload = {uid: "c", name: "big.zip", status: "error", error: "Upload failed"}

const draw = (props: Partial<Parameters<typeof ComposerAttachments>[0]> = {}) => {
    const handlers = {onRemove: vi.fn(), onDismissRejection: vi.fn(), onRetry: vi.fn()}
    render(
        <ComposerAttachments
            files={[done, uploading, failed]}
            rejections={[{name: "movie.mov", reason: "Too large · max 10 MB"}]}
            {...handlers}
            {...props}
        />,
    )
    return handlers
}

describe("the file cards", () => {
    it("truncates the name and shows kind and size", () => {
        stubWindow()
        draw()
        // Two parts, so a wide name keeps its extension.
        expect(screen.getByText("quarterly-financial-r…").parentElement?.textContent).toBe(
            "quarterly-financial-r….pdf",
        )
        // The board sets kind and size apart with a gap, not a dot.
        expect(screen.getByText("PDF")).toBeTruthy()
        expect(screen.getByText(/^2\.\d MB$/)).toBeTruthy()
    })

    it("reports the upload as a progress bar", () => {
        stubWindow()
        draw()
        const bar = screen.getByRole("progressbar", {name: "notes.md"})
        expect(bar.getAttribute("aria-valuenow")).toBe("42")
        expect(screen.getByText("Uploading")).toBeTruthy()
        expect(screen.getByText("42%")).toBeTruthy()
    })

    it("draws a failed upload and a refused file as failed cards, with a retry on the upload", () => {
        stubWindow()
        const {onRetry, onDismissRejection} = draw()
        expect(screen.getByText("Too large · max 10 MB")).toBeTruthy()
        // "Upload failed" and Retry, with no dot between (upload-retry).
        expect(screen.getByRole("button", {name: "Retry"}).parentElement?.textContent).toBe(
            "Upload failedRetry",
        )
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(onRetry).toHaveBeenCalledWith("c")
        fireEvent.click(screen.getByRole("button", {name: "Remove movie.mov"}))
        expect(onDismissRejection).toHaveBeenCalledWith(0)
    })

    it("keeps Retry on a failed file that could otherwise be opened", () => {
        stubWindow()
        const image: StagedUpload = {
            uid: "d",
            name: "shot.png",
            type: "image/png",
            // The card reads the kind from the file itself, so this one could be opened.
            originFileObj: new File(["x"], "shot.png", {type: "image/png"}),
            status: "error",
            error: "Upload failed",
        } as StagedUpload
        const {onRetry} = draw({files: [image], rejections: [], onView: vi.fn()})
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(onRetry).toHaveBeenCalledWith("d")
    })

    it("removes a file from its tile on desktop", () => {
        stubWindow()
        const {onRemove} = draw({rejections: []})
        fireEvent.click(screen.getByRole("button", {name: `Remove ${pdf.name}`}))
        expect(onRemove).toHaveBeenCalledWith("a")
    })

    it("gives each card one trailing remove button on touch", () => {
        stubWindow({touch: true})
        draw({files: [done], rejections: []})
        expect(screen.getAllByRole("button", {name: `Remove ${pdf.name}`})).toHaveLength(1)
    })

    it("draws nothing with no files", () => {
        stubWindow()
        const {container} = render(
            <ComposerAttachments
                files={[]}
                rejections={[]}
                onRemove={vi.fn()}
                onDismissRejection={vi.fn()}
            />,
        )
        expect(container.innerHTML).toBe("")
    })
})
