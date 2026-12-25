// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {PaneConfirmDialog, PaneDialog, PaneShell} from "../../../src/shell/pane"

import {renderInPane} from "./paneTestUtils"

afterEach(cleanup)

it("offers Cancel and the action only, and nothing closes it while the action runs", async () => {
    let finish: (ok: boolean) => void = () => undefined
    const onOpenChange = vi.fn()
    renderInPane(
        <PaneConfirmDialog
            open
            onOpenChange={onOpenChange}
            title="Make private?"
            description="Members lose access."
            confirmLabel="Make private"
            errorText="Could not make it private."
            onConfirm={() => new Promise<boolean>((resolve) => (finish = resolve))}
        >
            <p>2 people use it.</p>
        </PaneConfirmDialog>,
    )
    const names = () => screen.getAllByRole("button").map((each) => each.textContent)
    expect(names()).toEqual(["Cancel", "Make private"])
    await act(async () => screen.getByRole("button", {name: "Make private"}).click())
    fireEvent.keyDown(screen.getByRole("alertdialog"), {key: "Escape"})
    fireEvent.click(document.querySelector('[data-slot="alert-dialog-overlay"]')!)
    fireEvent.click(screen.getByRole("button", {name: "Cancel"}))
    expect(onOpenChange).not.toHaveBeenCalled()

    await act(async () => finish(false))
    // The failure is a banner between the description and what the dialog says besides.
    expect(screen.getByRole("alert").textContent).toBe("Could not make it private.")
    expect(screen.getByRole("alertdialog").textContent).toMatch(
        /Members lose access\..*Could not make it private\..*2 people use it\./,
    )
    fireEvent.click(screen.getByRole("button", {name: "Cancel"}))
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
})

// The dialog is 200px with its 40px banner, in a pane with 16px of space around it.
it.each([
    {pane: 600, margin: "-48px", case: "the top edge stays"},
    {pane: 252, margin: "-20px", case: "a short pane gives only the room it has"},
    {pane: 200, margin: "", case: "a full pane gives none"},
])("a failure in a pane of $pane px: $case", ({pane, margin}) => {
    const height = vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function (this: HTMLElement) {
            return this.dataset.slot === "alert-dialog-content" ? 200 : 40
        })
    const room = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(pane)
    try {
        // It fails in a dialog that is already open.
        const inPane = (failed: boolean) => (
            <PaneShell layout={{kind: "page"}}>
                <PaneDialog
                    open
                    onClose={() => undefined}
                    title="Delete it?"
                    failure={failed ? "Could not delete it." : undefined}
                    footer={<button>Delete</button>}
                />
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
