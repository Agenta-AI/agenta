/** @vitest-environment jsdom */
import {useState} from "react"

import {$isCodeNode} from "@lexical/code"
import {act, cleanup, render, waitFor} from "@testing-library/react"
import {getDefaultStore} from "jotai"
import {$getRoot, type LexicalEditor, PASTE_COMMAND} from "lexical"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ChatMessageList, type SimpleChatMessage} from "../../src/chat-message"
import {messageViewModeAtom} from "../../src/drill-in/state/messageViewModeAtom"

afterEach(cleanup)

// jsdom has no ResizeObserver; the message's collapse button makes one.
vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        disconnect() {}
    },
)

/** Over the 50,000-character default limit. */
const LARGE = Array.from({length: 2000}, (_, i) => `- Rule ${i}: use {{document}}`).join("\n")
const PROMPT = "first line\nsecond line\nlast line"

/** Pastes `LARGE` into `prompt` after `select` sets the selection. */
const paste = async (select: () => void, prompt = PROMPT, view: "text" | "markdown" = "text") => {
    let text = prompt
    const Prompt = () => {
        const [messages, setMessages] = useState<SimpleChatMessage[]>([
            {role: "system", content: prompt},
        ])
        text = messages[0].content as string
        return (
            <ChatMessageList
                messages={messages}
                onChange={setMessages}
                viewModes={["text", "markdown"]}
                maxPasteChars={Number.POSITIVE_INFINITY}
            />
        )
    }
    getDefaultStore().set(messageViewModeAtom, view)
    const {container} = render(<Prompt />)
    await waitFor(() => expect(container.querySelector("[contenteditable]")).not.toBeNull(), {
        timeout: 5000,
    })
    const editor = (
        container.querySelector("[contenteditable]") as HTMLElement & {
            __lexicalEditor: LexicalEditor
        }
    ).__lexicalEditor
    // "text" is the Markdown source, one code block; "markdown" is the rendered view.
    const isSource = () =>
        editor.getEditorState().read(() => $isCodeNode($getRoot().getFirstChild()))
    await waitFor(() => expect(isSource()).toBe(view === "text"))
    await act(async () => {
        editor.update(select, {discrete: true})
        const event = Object.assign(new Event("paste", {cancelable: true}), {
            clipboardData: {getData: (type: string) => (type === "text/plain" ? LARGE : "")},
        })
        editor.dispatchCommand(PASTE_COMMAND, event as unknown as ClipboardEvent)
    })
    await waitFor(() => expect(text.length).toBeGreaterThan(prompt.length))
    expect(isSource()).toBe(view === "text")
    return text
}

const $selectAll = () => {
    const root = $getRoot()
    root.select(0, root.getChildrenSize())
}

describe("a large paste into a prompt", () => {
    it("replaces the whole prompt when everything is selected", async () => {
        expect(await paste($selectAll)).toBe(LARGE)
    })

    it("replaces a prompt that starts with a heading in the rendered view", async () => {
        const text = await paste($selectAll, "## Title\n\nbody", "markdown")
        expect(text).toBe(LARGE)
    })

    it("keeps the dividers of a prompt without text", async () => {
        const text = await paste(() => $getRoot().selectEnd(), "---\n\n---", "markdown")
        expect(text).toContain("***\n\n***")
        expect(text).toContain(LARGE)
    })

    it("lands at the caret, not at the end", async () => {
        expect(
            await paste(() => {
                $getRoot().selectStart()
            }),
        ).toBe(LARGE + PROMPT)
    })
})
