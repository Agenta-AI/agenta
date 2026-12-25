// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {PaneShell, UnsavedChangesDialog, type LeaveQuestion} from "../../../src/shell/pane"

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
        // Beside the pane nothing takes the pointer, so the press lands on the document.
        expect(fireEvent.mouseDown(document.documentElement)).toBe(false)
        fireEvent.click(document.documentElement)
        expect(onAnswer.mock.calls).toEqual([["keep"], ["keep"]])
        expect(document.activeElement).toBe(button("Keep editing"))
    })

    it("an invalid form: Save is off, the reason is the description, and it opens centred", () => {
        ask({
            description: "Zendesk has changes.",
            problem: {kind: "invalid", reason: "Add a client ID"},
        })
        // Its place is the positioner's: an own offset put the first open at the top edge.
        expect(screen.getByRole("alertdialog").style.cssText).not.toMatch(/margin|align/)
        expect(button("Save changes")?.disabled).toBe(true)
        expect(described()).toBe("Add a client ID")
        expect(screen.queryByText("Zendesk has changes.")).toBeNull()
    })

    it("a failed save is a banner under the description, and Save works again", () => {
        const onAnswer = ask({
            description: "Zendesk has changes.",
            problem: {kind: "save-failed"},
        })
        expect(screen.getByRole("alert").textContent).toBe("Could not save your changes.")
        expect(described()).toBe("Zendesk has changes.")
        expect(screen.getByRole("alertdialog").textContent).toMatch(
            /Zendesk has changes\..*Could not save your changes\..*Keep editing/,
        )
        fireEvent.click(button("Save changes")!)
        expect(onAnswer).toHaveBeenCalledWith("save")
    })

    // The dialog is 200px with its 40px banner, in a pane with 16px of space around it.
    it.each([
        {pane: 600, margin: "-48px", case: "the top edge stays"},
        {pane: 252, margin: "-20px", case: "a short pane gives only the room it has"},
        {pane: 200, margin: "", case: "a full pane gives none"},
    ])("a failed save in a pane of $pane px: $case", ({pane, margin}) => {
        const height = vi
            .spyOn(HTMLElement.prototype, "offsetHeight", "get")
            .mockImplementation(function (this: HTMLElement) {
                return this.dataset.slot === "alert-dialog-content" ? 200 : 40
            })
        const room = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(pane)
        try {
            // A save fails in a dialog that is already open.
            const inPane = (failed: boolean) => (
                <PaneShell layout={{kind: "page"}}>
                    {dialog(failed ? {problem: {kind: "save-failed"}} : {}, false)}
                </PaneShell>
            )
            const {rerender} = render(inPane(false))
            rerender(inPane(true))
            expect(screen.getByRole("alertdialog").style.marginBottom).toBe(margin)
        } finally {
            height.mockRestore()
            room.mockRestore()
        }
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
