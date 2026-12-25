// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../../src/primitives/select"
import {PaneConfirmDialog} from "../../../src/shell/pane"

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}
Element.prototype.scrollIntoView ??= () => undefined

afterEach(cleanup)

const open = () => {
    const onOpenChange = vi.fn()
    render(
        <PaneConfirmDialog
            open
            title="Connect Zendesk"
            confirmLabel="Connect"
            onOpenChange={onOpenChange}
            onConfirm={() => undefined}
        >
            <Select defaultValue="oauth">
                <SelectTrigger aria-label="Sign in with">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="oauth">OAuth</SelectItem>
                </SelectContent>
            </Select>
        </PaneConfirmDialog>,
    )
    return onOpenChange
}

/** An open list takes the pointer from the page, so the press lands on the root. */
const pressOutside = () => {
    fireEvent.pointerDown(document.documentElement)
    fireEvent.mouseDown(document.documentElement)
    fireEvent.click(document.documentElement)
}

it("a press outside closes the open list first, and the dialog on the next press", async () => {
    const onOpenChange = open()
    fireEvent.keyDown(screen.getByRole("combobox"), {key: "ArrowDown"})
    expect(screen.getByRole("listbox")).toBeTruthy()
    // Radix listens for a press outside one task after the list opens.
    await new Promise((done) => setTimeout(done, 0))
    pressOutside()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByRole("listbox")).toBeNull()
    pressOutside()
    expect(onOpenChange).toHaveBeenCalledWith(false)
})

it("the menu that opened the dialog, still leaving, does not take the first press", () => {
    const menu = document.createElement("div")
    menu.setAttribute("role", "menu")
    menu.dataset.state = "closed"
    document.body.append(menu)
    const onOpenChange = open()
    pressOutside()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    menu.remove()
})
