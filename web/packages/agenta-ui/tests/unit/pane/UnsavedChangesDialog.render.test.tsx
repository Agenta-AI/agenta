// @vitest-environment jsdom
import {cleanup, fireEvent, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {UnsavedChangesDialog, type LeaveQuestion} from "../../../src/shell/pane"

import {renderInPane} from "./paneTestUtils"

afterEach(cleanup)

const ask = (question: Partial<LeaveQuestion> = {}, saving = false) => {
    const onAnswer = vi.fn()
    renderInPane(
        <UnsavedChangesDialog
            question={{offer: "save", ...question}}
            saving={saving}
            onAnswer={onAnswer}
        />,
    )
    return onAnswer
}
const button = (name: string) => screen.queryByRole("button", {name}) as HTMLButtonElement | null

describe("UnsavedChangesDialog", () => {
    it("has three answers and no ×; Escape keeps editing", () => {
        const onAnswer = ask({saveLabel: "Connect"})
        expect(screen.getAllByRole("button").map((each) => each.textContent)).toEqual([
            "Keep editing",
            "Discard",
            "Connect",
        ])
        fireEvent.click(button("Discard")!)
        fireEvent.click(button("Connect")!)
        fireEvent.keyDown(screen.getByRole("alertdialog"), {key: "Escape"})
        expect(onAnswer.mock.calls).toEqual([["discard"], ["save"], ["keep"]])
    })

    it("takes the focus, and a click outside keeps editing", () => {
        const onAnswer = ask()
        expect(document.activeElement).toBe(button("Keep editing"))
        fireEvent.click(document.querySelector('[data-slot="alert-dialog-overlay"]')!)
        expect(onAnswer.mock.calls).toEqual([["keep"]])
    })

    it("an invalid form: Save is off and the dialog says why", () => {
        ask({problem: {kind: "invalid", reason: "Add a client ID"}})
        expect(button("Save changes")?.disabled).toBe(true)
        expect(screen.getByRole("alert").textContent).toBe("Add a client ID")
    })

    it("a failed save shows its line and Save works again", () => {
        const onAnswer = ask({problem: {kind: "save-failed"}})
        expect(screen.getByRole("alert").textContent).toContain("Couldn't save")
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
