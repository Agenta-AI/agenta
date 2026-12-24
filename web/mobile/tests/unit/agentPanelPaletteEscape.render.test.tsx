// @vitest-environment jsdom
/**
 * Escape with a composer list open in the side panel closes the list only; the panel stays.
 */
import {createRef} from "react"

import type {PaletteSection, PaletteSpec} from "@agenta/editor/palette"
import {RichChatInput, type RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {PaneFrame} from "@agenta/ui/pane"
import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)

afterEach(cleanup)

const slashCommands: PaletteSection[] = [
    {
        key: "commands",
        title: "Commands",
        items: [{key: "new", label: "new", kind: "action"}],
    },
]

const filePalette = {
    key: "files",
    trigger: "@",
    label: "Files",
    pickVerb: "add",
    sections: [
        {
            key: "files",
            title: "Files",
            items: [{key: "notes", label: "notes.md", kind: "insert"}],
        },
    ],
} as PaletteSpec

const draw = () => {
    const onClose = vi.fn()
    const ref = createRef<RichChatInputHandle>()
    render(
        <PaneFrame
            open
            kind="floating"
            width={360}
            onWidthCommit={() => undefined}
            pageMinWidth={360}
            label="Builder"
            onClose={onClose}
            page={null}
        >
            <RichChatInput
                ref={ref}
                onSubmit={vi.fn()}
                slashCommands={slashCommands}
                filePalette={filePalette}
            />
        </PaneFrame>,
    )
    return {onClose, ref}
}

const pressEscape = async () =>
    act(async () => {
        const field = document.querySelector<HTMLElement>("[contenteditable]")
        field?.dispatchEvent(
            new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}),
        )
    })

describe("Escape in the side panel's composer", () => {
    it.each([
        ["/", "the / list"],
        ["@", "the @ list"],
    ])("with %s typed closes %s and leaves the panel open", async (trigger) => {
        const {onClose, ref} = draw()
        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText(trigger)
        })
        expect(screen.getByRole("listbox")).toBeTruthy()
        await pressEscape()
        expect(screen.queryByRole("listbox")).toBeNull()
        expect(onClose).not.toHaveBeenCalled()
        // With no list left, the next Escape is the panel's.
        await pressEscape()
        expect(onClose).toHaveBeenCalledTimes(1)
    })
})
