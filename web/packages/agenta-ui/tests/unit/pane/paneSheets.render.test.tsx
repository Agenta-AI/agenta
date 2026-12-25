// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, createEvent, fireEvent, screen} from "@testing-library/react"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

import {
    PaneBody,
    PaneConfirmDialog,
    PaneDialogFrame,
    UnsavedChangesDialog,
} from "../../../src/shell/pane"

import {renderInPane} from "./paneTestUtils"

beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }))
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const sheet = () => document.querySelector<HTMLElement>("[data-pane-sheet]")!
const frame = () => act(async () => void (await new Promise((done) => setTimeout(done, 40))))
const touch = (kind: "touchStart" | "touchMove" | "touchEnd", node: Element, y = 0) => {
    const event = createEvent[kind](node)
    const at = {value: [{clientX: 0, clientY: y}]}
    Object.defineProperties(event, {touches: at, changedTouches: at})
    fireEvent(node, event)
}
const swipeDown = async (from: Element) => {
    await frame()
    touch("touchStart", from, 0)
    touch("touchMove", from, 300)
    await frame()
    touch("touchEnd", from)
}

const form = (onClose: () => void) => (
    <PaneDialogFrame open title="Rename agent" onClose={onClose} onClosed={() => undefined}>
        <PaneBody>
            <p>Name</p>
            <input aria-label="Name" />
        </PaneBody>
    </PaneDialogFrame>
)

it.each([
    {name: "a form", dialog: form},
    {
        name: "a confirm question",
        dialog: (onClose: () => void) => (
            <PaneConfirmDialog
                open
                title="Remove?"
                confirmLabel="Remove"
                onOpenChange={onClose}
                onConfirm={() => undefined}
            />
        ),
    },
    {
        name: "the leave question",
        dialog: (onClose: () => void) => (
            <UnsavedChangesDialog question={{offer: "save"}} saving={false} onAnswer={onClose} />
        ),
    },
])("on a phone $name is a sheet with a handle that a swipe down closes", async ({dialog}) => {
    const onClose = vi.fn()
    renderInPane(dialog(onClose), {kind: "phone"})
    expect(sheet().querySelector("[data-sheet-handle]")).toBeTruthy()
    await swipeDown(sheet())
    expect(onClose).toHaveBeenCalledOnce()
})

it("a sheet that must stay (it saves, or asks first) goes back to its place", async () => {
    const onClose = vi.fn()
    renderInPane(form(onClose), {kind: "phone"})
    await swipeDown(screen.getByText("Name"))
    expect(sheet().style.transform).toBe("translateY(300px)")
    await act(async () => void (await new Promise((done) => setTimeout(done, 200))))
    expect(onClose).toHaveBeenCalledOnce()
    expect(sheet().style.transform).toBe("")
})

it("a drag that starts in a field does not move the sheet", async () => {
    const onClose = vi.fn()
    renderInPane(form(onClose), {kind: "phone"})
    await swipeDown(screen.getByLabelText("Name"))
    expect(onClose).not.toHaveBeenCalled()
})

it("a form that did not save keeps its top edge: the banner moves only the buttons", () => {
    vi.stubGlobal("matchMedia", () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }))
    const height = vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function (this: HTMLElement) {
            return this.dataset.slot === "dialog-content" ? 200 : 40
        })
    const room = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600)
    const Rename = () => {
        const [failed, setFailed] = useState(false)
        return (
            <PaneDialogFrame
                open
                title="Rename agent"
                onClose={() => undefined}
                onClosed={() => undefined}
            >
                <PaneBody>
                    {failed ? <div data-dialog-failure="">Could not save your changes.</div> : null}
                    <button onClick={() => setFailed(true)}>Rename</button>
                </PaneBody>
            </PaneDialogFrame>
        )
    }
    try {
        renderInPane(<Rename />)
        fireEvent.click(screen.getByText("Rename"))
        // The 40px banner and the 16px gap of the body.
        expect(screen.getByRole("dialog").style.marginBottom).toBe("-56px")
    } finally {
        height.mockRestore()
        room.mockRestore()
    }
})
