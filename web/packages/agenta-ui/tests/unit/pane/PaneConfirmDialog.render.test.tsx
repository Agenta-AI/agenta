// @vitest-environment jsdom
import {act, cleanup, fireEvent, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {PaneConfirmDialog} from "../../../src/shell/pane"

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
