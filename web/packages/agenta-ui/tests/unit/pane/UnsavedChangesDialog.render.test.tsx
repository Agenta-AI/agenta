// @vitest-environment jsdom
import {cleanup, fireEvent, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {UnsavedChangesDialog, type LeaveQuestion} from "../../../src/shell/pane"

import {renderInPane} from "./paneTestUtils"

afterEach(cleanup)

const dialog = (question: Partial<LeaveQuestion>, saving: boolean, onAnswer = vi.fn()) => (
    <UnsavedChangesDialog
        question={{offer: "save", ...question}}
        saving={saving}
        onAnswer={onAnswer}
    />
)
const ask = (question: Partial<LeaveQuestion> = {}, saving = false) => {
    const onAnswer = vi.fn()
    renderInPane(dialog(question, saving, onAnswer))
    return onAnswer
}
const button = (name: string) => screen.queryByRole("button", {name}) as HTMLButtonElement | null
/** What a screen reader reads as the dialog's description. */
const described = () =>
    document.getElementById(screen.getByRole("alertdialog").getAttribute("aria-describedby") ?? "")
        ?.textContent

describe("UnsavedChangesDialog", () => {
    it("has Discard, Save and a × that keeps editing, as Escape does", () => {
        const onAnswer = ask({saveLabel: "Connect"})
        expect(screen.getAllByRole("button")).toEqual([
            button("Discard"),
            button("Connect"),
            button("Keep editing"),
        ])
        fireEvent.click(button("Discard")!)
        fireEvent.click(button("Connect")!)
        fireEvent.click(button("Keep editing")!)
        fireEvent.keyDown(screen.getByRole("alertdialog"), {key: "Escape"})
        expect(onAnswer.mock.calls).toEqual([["discard"], ["save"], ["keep"], ["keep"]])
    })

    it("a sheet has no ×, and the focus is not on Discard", () => {
        renderInPane(dialog({}, false), {kind: "phone"})
        expect(button("Keep editing")).toBeNull()
        expect(document.activeElement).toBe(screen.getByRole("alertdialog"))
    })

    it("takes the focus, and a click outside keeps editing", () => {
        const onAnswer = ask()
        expect(document.activeElement).toBe(button("Keep editing"))
        fireEvent.click(document.querySelector('[data-slot="alert-dialog-overlay"]')!)
        // Beside the pane nothing takes the pointer, so the press lands on the document.
        expect(fireEvent.mouseDown(document.documentElement)).toBe(false)
        fireEvent.click(document.documentElement)
        expect(onAnswer.mock.calls).toEqual([["keep"], ["keep"]])
        expect(document.activeElement).toBe(button("Keep editing"))
    })

    it("an invalid form: Save is off, a warning says why under the description, and it opens centred", () => {
        ask({
            description: "Zendesk has changes.",
            problem: {kind: "invalid", reason: "Add a client ID"},
        })
        // Its place is the positioner's: an own offset put the first open at the top edge.
        expect(screen.getByRole("alertdialog").style.cssText).not.toMatch(/margin|align/)
        expect(button("Save changes")?.disabled).toBe(true)
        expect(described()).toBe("Zendesk has changes.")
        expect(screen.getByText("Add a client ID").closest('[data-tone="warning"]')).toBeTruthy()
    })

    it("a failed save leaves the question as it was, and Save works again", () => {
        const onAnswer = ask({
            description: "Zendesk has changes.",
            problem: {kind: "save-failed", text: "Could not save your changes."},
        })
        expect(described()).toBe("Zendesk has changes.")
        // Its text is in the toast.
        expect(screen.queryByText("Could not save your changes.")).toBeNull()
        fireEvent.click(button("Save changes")!)
        expect(onAnswer).toHaveBeenCalledWith("save")
    })

    it("a view that cannot save from here offers only Discard", () => {
        ask({offer: "discard-only"})
        expect(button("Save changes")).toBeNull()
        expect(button("Discard")).toBeTruthy()
    })

    it("takes no answer while its save runs", () => {
        const onAnswer = ask({}, true)
        fireEvent.keyDown(screen.getByRole("alertdialog"), {key: "Escape"})
        expect(button("Discard")?.disabled).toBe(true)
        expect(onAnswer).not.toHaveBeenCalled()
    })
})
