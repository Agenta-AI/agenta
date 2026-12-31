// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {PaneDialog, PaneShell} from "../../../src/shell/pane"

afterEach(cleanup)

const show = (modal?: boolean) => {
    const onClose = vi.fn()
    render(
        <>
            <button>Send</button>
            <PaneShell layout={{kind: "docked", size: "regular"}}>
                <PaneDialog
                    open
                    modal={modal}
                    onClose={onClose}
                    title="The file changed"
                    footer={<button>Reload</button>}
                />
            </PaneShell>
        </>,
    )
    return onClose
}

const pagePointer = () => getComputedStyle(document.body).pointerEvents

it("not modal: what is beside the pane stays usable, and its Escape is not an answer", async () => {
    const onClose = show(false)
    expect(screen.getByRole("alertdialog", {name: "The file changed"})).toBeTruthy()
    const beside = screen.getByRole("button", {name: "Send"})
    expect(pagePointer()).not.toBe("none")
    beside.focus()
    // A focus trap would take it back.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.activeElement).toBe(beside)
    fireEvent.keyDown(beside, {key: "Escape"})
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(screen.getByRole("button", {name: "Reload"}), {key: "Escape"})
    expect(onClose).toHaveBeenCalledOnce()
})

it("modal by default: what is beside the pane is out of reach", async () => {
    show()
    await waitFor(() => expect(pagePointer()).toBe("none"))
    expect(screen.queryByRole("button", {name: "Send"})).toBeNull()
})
