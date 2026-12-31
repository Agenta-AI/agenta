/**
 * @vitest-environment jsdom
 *
 * A `/` row that opens a menu (`/model`) keeps that menu open when picked with Enter. The key goes
 * outside `act` on purpose: inside it React's render waits for the editor's commit, which hides
 * the order a browser runs them in.
 */
import {createRef, type MutableRefObject} from "react"

import type {PaletteSection} from "@agenta/editor/palette"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {act, cleanup, render, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../../../src/assets/attachmentRules"
import {ChatComposer} from "../../../../src/components/ChatComposer"
import type {ComposerModel} from "../../../../src/components/composer/ComposerModelMenu"
import type {useComposerAttachments} from "../../../../src/hooks/useComposerAttachments"

import {stubWindow} from "./media"

const actEnvironment = globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}
const setSelection = Selection.prototype.setBaseAndExtent
beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false
})
afterEach(() => {
    cleanup()
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
    Selection.prototype.setBaseAndExtent = setSelection
})

/** As a browser does and jsdom does not: a selection set inside an editable field focuses it. */
const focusFollowsSelection = () => {
    // The focused field then scrolls its caret into view, which measures a range.
    Range.prototype.getBoundingClientRect ??= () => new DOMRect()
    Selection.prototype.setBaseAndExtent = function (this: Selection, ...args) {
        setSelection.apply(this, args)
        const host = args[0] instanceof Element ? args[0] : args[0].parentElement
        host?.closest<HTMLElement>('[contenteditable="true"]')?.focus()
    }
}

const attachments = {
    uploadsEnabled: false,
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

const model: ComposerModel = {
    groups: [
        {
            key: "anthropic",
            label: "Anthropic",
            iconKey: "anthropic",
            options: [
                {value: "claude-sonnet-5-5", label: "Sonnet 5.5"},
                {value: "claude-opus-5-5", label: "Opus 5.5"},
            ],
        },
    ],
    value: "claude-sonnet-5-5",
    onPick: vi.fn(),
}

const draw = () => {
    stubWindow()
    const inputRef =
        createRef<RichChatInputHandle>() as MutableRefObject<RichChatInputHandle | null>
    const modelMenuRef: MutableRefObject<(() => void) | null> = {current: null}
    const slashCommands: PaletteSection[] = [
        {
            key: "commands",
            title: "Commands",
            items: [
                {
                    key: "model",
                    label: "model",
                    description: "Switch the model",
                    kind: "action",
                    onSelect: () => modelMenuRef.current?.(),
                },
            ],
        },
    ]
    render(
        <ChatComposer
            onSubmit={vi.fn()}
            attachments={attachments}
            streaming={false}
            inputRef={inputRef}
            model={model}
            modelMenuRef={modelMenuRef}
            slashCommands={slashCommands}
        />,
    )
    return {inputRef}
}

const typeSlash = async (inputRef: MutableRefObject<RichChatInputHandle | null>, text: string) => {
    await screen.findByRole("combobox", {name: "Chat message"}, {timeout: 5_000})
    await act(async () => {
        inputRef.current?.focus()
        inputRef.current?.insertText(text)
    })
    await waitFor(() => expect(document.querySelector('[role="listbox"]')).not.toBeNull(), {
        timeout: 3_000,
    })
}

/** Lets the editor's deferred commit and React's render both run, as after a real key press. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

describe("a / row that opens a menu", () => {
    it.each([
        ["at the start", "/"],
        ["after text", "keep this text /mod"],
    ])("keeps the model menu open when picked with Enter %s", async (_name, text) => {
        const {inputRef} = draw()
        await typeSlash(inputRef, text)
        focusFollowsSelection()
        const field = screen.getByRole("combobox", {name: "Chat message"})
        field.dispatchEvent(
            new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}),
        )
        await settle()
        const menu = screen.queryByRole("dialog", {name: "Models"})
        expect(menu).not.toBeNull()
        expect(menu?.contains(document.activeElement)).toBe(true)
        expect(inputRef.current?.getMarkdown().trim()).toBe(text.replace(/\/\w*$/, "").trim())
    })
})
