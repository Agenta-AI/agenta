// @vitest-environment jsdom
/** A form dialog that a row of another overlay opens: the overlay closes a moment later. */
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {PaneDialogFrame} from "../../src/shell/pane"
import {BottomSheetMenu} from "../../src/shell/phone"

vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)
afterEach(cleanup)

const Host = () => {
    const [menu, setMenu] = useState(false)
    const [form, setForm] = useState<"none" | "open" | "closing">("none")
    return (
        <>
            <button onClick={() => setMenu(true)}>Menu</button>
            <BottomSheetMenu
                open={menu}
                onOpenChange={setMenu}
                title="Agent"
                items={[{key: "rename", label: "Rename", onSelect: () => setForm("open")}]}
            />
            {form === "none" ? null : (
                <PaneDialogFrame
                    open={form === "open"}
                    title="Rename agent"
                    onClose={() => setForm("closing")}
                    onClosed={() => setForm("none")}
                >
                    <input autoFocus aria-label="Name" />
                    <button onClick={() => setForm("closing")}>Cancel</button>
                </PaneDialogFrame>
            )}
        </>
    )
}

it("the form keeps the focus while the sheet leaves, then gives it back to the menu's button", async () => {
    render(<Host />)
    const opener = screen.getByText("Menu")
    opener.focus()
    fireEvent.click(opener)
    fireEvent.click(await screen.findByText("Rename"))
    const name = await screen.findByLabelText("Name")
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(document.activeElement).toBe(name)
    fireEvent.click(screen.getByText("Cancel"))
    await waitFor(() => expect(document.activeElement).toBe(opener))
})
