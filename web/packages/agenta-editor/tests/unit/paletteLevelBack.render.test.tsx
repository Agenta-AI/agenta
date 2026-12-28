/**
 * @vitest-environment jsdom
 *
 * A second level of the list has a header row; a click anywhere on it goes back one level.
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

const palette: PaletteSpec = {
    key: "commands",
    trigger: "/",
    label: "Commands",
    pickVerb: "run",
    sections: [
        {
            key: "commands",
            title: "Commands",
            items: [
                {
                    key: "permissions",
                    label: "permissions",
                    kind: "action",
                    level: {
                        key: "policies",
                        label: "Permissions",
                        pickVerb: "set",
                        sections: [
                            {
                                key: "policies",
                                title: "Policies",
                                items: [{key: "ask", label: "Ask first", kind: "action"}],
                            },
                        ],
                    },
                },
            ],
        },
    ],
} as PaletteSpec

describe("the header of a second level", () => {
    it("goes back when the level's name is clicked, not only the caret", async () => {
        const ref = createRef<RichChatInputHandle>()
        render(<RichChatInput ref={ref} onSubmit={vi.fn()} filePalette={palette} />)
        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("/")
        })
        await act(async () => {
            fireEvent.keyDown(document.querySelector('[contenteditable="true"]')!, {key: "Enter"})
        })
        expect(screen.getByRole("option", {name: /ask first/i})).toBeTruthy()

        await act(async () => {
            fireEvent.click(screen.getByText("Permissions"))
        })
        expect(screen.queryByRole("option", {name: /ask first/i})).toBeNull()
        expect(screen.getByRole("option", {name: /permissions/i})).toBeTruthy()
    })
})
