// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {LoadingButton} from "../../../src/composed"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

it("a busy button keeps its name and its label's room, and takes no second click", () => {
    const onClick = vi.fn()
    const {rerender} = render(<LoadingButton onClick={onClick}>Connect</LoadingButton>)
    fireEvent.click(screen.getByRole("button", {name: "Connect"}))
    rerender(
        <LoadingButton loading onClick={onClick}>
            Connect
        </LoadingButton>,
    )
    const button = screen.getByRole("button", {name: "Connect"})
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
    expect(button.getAttribute("aria-busy")).toBe("true")
    expect(button.textContent).toBe("Connect")
})

it("says what runs in place of its label", () => {
    const view = (loading: boolean) => (
        <LoadingButton loading={loading} loadingLabel="Deleting">
            Delete
        </LoadingButton>
    )
    const {rerender} = render(view(false))
    expect(screen.getByRole("button").textContent).toBe("Delete")
    rerender(view(true))
    expect(screen.getByRole("button", {name: "Deleting"}).textContent).toBe("Deleting")
})

it("is the same node, with the focus, when its reason to be off comes and goes", () => {
    // The tooltip opens on the button that has the focus; Radix measures it.
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    const {rerender} = render(<LoadingButton>Save</LoadingButton>)
    const button = screen.getByRole("button", {name: "Save"})
    act(() => button.focus())
    rerender(<LoadingButton disabledReason="Add a name">Save</LoadingButton>)
    expect(document.activeElement).toBe(screen.getByRole("button", {name: "Save"}))
    expect(document.activeElement).toBe(button)
    rerender(<LoadingButton>Save</LoadingButton>)
    expect(document.activeElement).toBe(button)
    // The focus left while there was no reason: a new one must not show by itself.
    act(() => button.blur())
    rerender(<LoadingButton disabledReason="Add a name">Save</LoadingButton>)
    expect(screen.queryByRole("tooltip")).toBeNull()
})
