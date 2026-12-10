/**
 * @vitest-environment jsdom
 *
 * What an `@` mention draws and ships: one chip in the draft, inline code in the message, and the
 * caret outside the chip.
 */
import {createRef} from "react"

import {act, cleanup, render} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {RichChatInput, type RichChatInputHandle} from "../../src/rich-chat-input"
import type {PaletteSpec} from "../../src/rich-chat-input/assets/palette"

afterEach(cleanup)

// The palette's hover fill re-measures on resize; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

const filePalette: PaletteSpec = {
    key: "files",
    trigger: "@",
    allowSlashInQuery: true,
    label: "Files",
    filterMode: "none",
    pickVerb: "insert",
    sections: [
        {
            key: "root",
            title: "Root",
            items: [
                {
                    key: "report",
                    label: "slop-report.md",
                    kind: "insert",
                    insertText: "audits/2026-08/slop-report.md",
                    insertAs: "chip",
                    chip: "file",
                },
            ],
        },
    ],
}

const setup = () => {
    const onSubmit = vi.fn()
    const ref = createRef<RichChatInputHandle>()
    const view = render(<RichChatInput ref={ref} onSubmit={onSubmit} filePalette={filePalette} />)
    return {onSubmit, ref, view}
}

const pickFirstRow = async () => {
    const row = document.querySelector<HTMLElement>('[role="option"]')
    expect(row).not.toBeNull()
    await act(async () => {
        row?.dispatchEvent(new MouseEvent("mousedown", {bubbles: true, cancelable: true}))
    })
}

describe("the @ palette's insertion", () => {
    it("draws the pick as one chip with the file name", async () => {
        const {ref, view} = setup()

        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("@")
        })
        await pickFirstRow()

        const chips = view.container.querySelectorAll('[data-slot="mention-chip"]')
        expect(chips).toHaveLength(1)
        expect(chips[0].textContent).toBe("slop-report.md")
    })

    it("ships the path as inline code, not as escaped backticks", async () => {
        const {onSubmit, ref, view} = setup()

        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("Compare @")
        })
        await pickFirstRow()

        const send = view.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
        await act(async () => send?.click())
        expect(onSubmit).toHaveBeenCalledWith("Compare @`audits/2026-08/slop-report.md`")
    })

    it("leaves the caret outside the chip, so the next word is plain text", async () => {
        const {onSubmit, ref, view} = setup()

        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("@")
        })
        await pickFirstRow()
        await act(async () => ref.current?.insertText("now"))

        const send = view.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
        await act(async () => send?.click())
        expect(onSubmit).toHaveBeenCalledWith("@`audits/2026-08/slop-report.md` now")
    })

    it("puts one separator after a mention placed mid-sentence, not two", async () => {
        const {onSubmit, ref, view} = setup()

        await act(async () => {
            ref.current?.focus()
            ref.current?.insertText("see @ later")
        })
        // Caret back to just after the `@`, so the run reopens with ` later` as its tail.
        await act(async () => {
            const editor = view.container.querySelector<HTMLElement>('[contenteditable="true"]')!
            const text = editor.querySelector("span[data-lexical-text]")!.firstChild!
            const selection = window.getSelection()!
            selection.collapse(text, "see @".length)
            document.dispatchEvent(new Event("selectionchange"))
        })
        await pickFirstRow()

        const send = view.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
        await act(async () => send?.click())
        expect(onSubmit).toHaveBeenCalledWith("see @`audits/2026-08/slop-report.md` later")
    })
})
