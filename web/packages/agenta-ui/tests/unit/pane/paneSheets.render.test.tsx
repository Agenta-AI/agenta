// @vitest-environment jsdom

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
