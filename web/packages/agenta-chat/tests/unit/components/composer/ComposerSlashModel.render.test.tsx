// @vitest-environment jsdom
import {createRef, type MutableRefObject, type RefObject} from "react"

import type {PaletteSection} from "@agenta/editor/palette"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../../../src/assets/attachmentRules"
import {ChatComposer} from "../../../../src/components/ChatComposer"
import type {useComposerAttachments} from "../../../../src/hooks/useComposerAttachments"

import {stubWindow} from "./media"

afterEach(cleanup)

const attachments = {
    uploadsEnabled: true,
    files: [],
    rejections: [],
    limits: DEFAULT_ATTACHMENT_LIMITS,
    atMax: false,
    attachmentsSettled: true,
    uploadBlockReason: undefined,
    addFiles: vi.fn(),
    removeFile: vi.fn(),
    dismissRejection: vi.fn(),
    uploads: {retry: vi.fn(), canRetry: vi.fn()},
} as unknown as ReturnType<typeof useComposerAttachments>

const draw = async () => {
    stubWindow()
    const inputRef = createRef<RichChatInputHandle>()
    const modelMenuRef: MutableRefObject<(() => void) | null> = {current: null}
    const onSubmit = vi.fn()
    const onNew = vi.fn()
    const slashCommands: PaletteSection[] = [
        {
            key: "commands",
            title: "Commands",
            items: [
                {
                    key: "model",
                    label: "/model",
                    kind: "open",
                    onSelect: () => modelMenuRef.current?.(),
                },
                {key: "new", label: "/new", kind: "action", onSelect: onNew},
            ],
        },
    ]
    const view = render(
        <ChatComposer
            onSubmit={onSubmit}
            attachments={attachments}
            inputRef={inputRef}
            slashCommands={slashCommands}
            modelMenuRef={modelMenuRef}
            model={{
                groups: [{key: "a", label: "Anthropic", options: [{value: "opus", label: "Opus"}]}],
                value: "opus",
                onPick: vi.fn(),
            }}
        />,
    )
    const field = await waitFor(
        () => {
            const node = view.container.querySelector<HTMLElement>("[contenteditable=true]")
            if (!node) throw new Error("no field")
            return node
        },
        {timeout: 5000},
    )
    return {inputRef, field, onSubmit, onNew}
}
const type = (ref: RefObject<RichChatInputHandle | null>, text: string) =>
    act(async () => {
        ref.current?.focus()
        ref.current?.insertText(text)
    })
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 60))))
const pickers = {
    Enter: (field: HTMLElement) => fireEvent.keyDown(field, {key: "Enter"}),
    Tab: (field: HTMLElement) => fireEvent.keyDown(field, {key: "Tab"}),
    click: () => fireEvent.mouseDown(document.querySelector('[role="option"]')!),
}

describe("the / commands", () => {
    it.each(["Enter", "Tab", "click"] as const)(
        "/model opens the model menu with %s",
        async (by) => {
            const {inputRef, field, onSubmit} = await draw()
            await type(inputRef, "/model")
            await act(async () => void pickers[by](field))
            await settle()
            expect(screen.getByRole("listbox", {name: "Models"})).toBeTruthy()
            expect(
                screen.getByRole("listbox", {name: "Models"}).contains(document.activeElement),
            ).toBe(true)
            expect(inputRef.current?.getMarkdown()).toBe("")
            expect(onSubmit).not.toHaveBeenCalled()
        },
    )

    it.each(["Enter", "Tab", "click"] as const)("/new runs once with %s", async (by) => {
        const {inputRef, field, onNew} = await draw()
        await type(inputRef, "/new")
        await act(async () => void pickers[by](field))
        await settle()
        expect(onNew).toHaveBeenCalledOnce()
    })

    it.each(["Enter", "Tab", "click"] as const)(
        "a command picked with %s runs after its text left the field",
        async (by) => {
            const {inputRef, field, onNew} = await draw()
            const seen: string[] = []
            onNew.mockImplementation(() => seen.push(field.textContent ?? ""))
            await type(inputRef, "/new")
            await act(async () => void pickers[by](field))
            await settle()
            expect(seen).toEqual([""])
        },
    )

    it("Shift+Tab picks nothing, so it still leaves the field", async () => {
        const {inputRef, field, onNew} = await draw()
        await type(inputRef, "/new")
        await act(async () => void fireEvent.keyDown(field, {key: "Tab", shiftKey: true}))
        await settle()
        expect(onNew).not.toHaveBeenCalled()
        expect(inputRef.current?.getMarkdown()).toBe("/new")
    })
})
