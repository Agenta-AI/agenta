/**
 * @vitest-environment jsdom
 *
 * A folder row in the `@` list opens to what it holds: → on the keyboard, or its open button.
 */
import {createRef} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {RichChatInput, type RichChatInputHandle} from "../../src/rich-chat-input"
import type {PaletteSpec} from "../../src/rich-chat-input/assets/palette"

afterEach(cleanup)

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

const setup = () => {
    const onQueryChange = vi.fn()
    const palette: PaletteSpec = {
        key: "files",
        trigger: "@",
        allowSlashInQuery: true,
        label: "Files",
        filterMode: "none",
        pickVerb: "insert",
        onQueryChange,
        sections: [
            {
                key: "files",
                title: "Files",
                items: [
                    {
                        key: "docs",
                        label: "docs/",
                        kind: "insert",
                        insertText: "docs/",
                        insertAs: "chip",
                        chip: "folder",
                        openQuery: "docs/",
                    },
                ],
            },
        ],
    }
    const ref = createRef<RichChatInputHandle>()
    const view = render(<RichChatInput ref={ref} onSubmit={vi.fn()} filePalette={palette} />)
    return {onQueryChange, ref, view}
}

const typeAt = async (ref: React.RefObject<RichChatInputHandle | null>) => {
    await act(async () => {
        ref.current?.focus()
        ref.current?.insertText("@")
    })
}

describe("a folder in the @ list", () => {
    it("names → open in the footer while the folder is active", async () => {
        const {ref} = setup()
        await typeAt(ref)
        expect(screen.getByRole("listbox").parentElement?.textContent).toContain("→open")
    })

    it("opens with →, which types its path after @ and keeps the list open", async () => {
        const {onQueryChange, ref, view} = setup()
        await typeAt(ref)
        const field = view.container.querySelector<HTMLElement>('[contenteditable="true"]')!
        await act(async () => {
            fireEvent.keyDown(field, {key: "ArrowRight"})
        })
        expect(field.textContent).toBe("@docs/")
        expect(onQueryChange).toHaveBeenLastCalledWith("docs/")
        expect(screen.getByRole("listbox")).toBeTruthy()
        expect(view.container.querySelector('[data-slot="mention-chip"]')).toBeNull()
    })

    it("opens from its button, for a mouse or a touch, without inserting the folder", async () => {
        const {ref, view} = setup()
        await typeAt(ref)
        const open = screen.getByRole("button", {name: "Open docs/"})
        await act(async () => {
            open.dispatchEvent(new MouseEvent("mousedown", {bubbles: true, cancelable: true}))
        })
        const field = view.container.querySelector<HTMLElement>('[contenteditable="true"]')!
        expect(field.textContent).toBe("@docs/")
        expect(view.container.querySelector('[data-slot="mention-chip"]')).toBeNull()
    })
})
