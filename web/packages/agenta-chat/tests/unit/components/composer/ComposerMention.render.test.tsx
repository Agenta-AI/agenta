// @vitest-environment jsdom
import {createRef} from "react"

import type {PaletteSpec} from "@agenta/editor/palette"
import {RichChatInput, type RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {act, cleanup, render} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {stubWindow} from "./media"

afterEach(cleanup)

const filePalette: PaletteSpec = {
    key: "files",
    trigger: "@",
    allowSlashInQuery: true,
    label: "Files",
    filterMode: "label",
    pickVerb: "insert",
    sections: [
        {
            key: "recent",
            title: "Recent",
            items: [
                {
                    key: "a",
                    label: "brief.md",
                    kind: "insert",
                    insertText: "docs/brief.md",
                    insertAs: "chip",
                    chip: "file",
                },
            ],
        },
        {
            key: "files",
            title: "Files",
            items: [
                {
                    key: "b",
                    label: "notes.txt",
                    kind: "insert",
                    insertText: "notes.txt",
                    insertAs: "chip",
                    chip: "file",
                },
            ],
        },
    ],
}

const draw = () => {
    stubWindow()
    const onSubmit = vi.fn()
    const ref = createRef<RichChatInputHandle>()
    const view = render(<RichChatInput ref={ref} onSubmit={onSubmit} filePalette={filePalette} />)
    const field = view.container.querySelector<HTMLElement>("[contenteditable]")
    if (!field) throw new Error("no field")
    return {ref, view, field, onSubmit}
}

const press = async (field: HTMLElement, key: string) =>
    act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}))
    })

const chips = (root: HTMLElement) => root.querySelectorAll('[data-slot="mention-chip"]')

describe("the @ list", () => {
    it("shows Recent, then Files", async () => {
        const {ref} = draw()
        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("@")
        })
        const titles = [...document.querySelectorAll('[role="presentation"]')].map(
            (n) => n.textContent,
        )
        expect(titles).toEqual(["Recent", "Files"])
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
    })

    it("unfolds with the menus' open motion", async () => {
        const {ref} = draw()
        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("@")
        })
        const motion = document.querySelector('.ag-overlay-motion[data-state="open"]')
        expect(motion?.querySelector('[role="listbox"]')).not.toBeNull()
    })

    it("filters by the typed name and inserts a chip with Enter", async () => {
        const {ref, view, field} = draw()
        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("@notes")
        })
        expect([...document.querySelectorAll('[role="option"]')].map((n) => n.textContent)).toEqual(
            [expect.stringContaining("notes.txt")],
        )
        await press(field, "Enter")
        expect(chips(view.container)).toHaveLength(1)
        expect(document.querySelector('[role="listbox"]')).toBeNull()
    })

    it("removes the chip with one Backspace", async () => {
        const {ref, view, field} = draw()
        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("@")
        })
        await press(field, "Enter")
        expect(chips(view.container)).toHaveLength(1)
        await press(field, "Backspace")
        expect(chips(view.container)).toHaveLength(0)
    })
})
