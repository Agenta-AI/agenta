/** @vitest-environment jsdom */
import {useState} from "react"

import {$isCodeNode} from "@lexical/code"
import {act, cleanup, render, waitFor} from "@testing-library/react"
import {$getRoot, type LexicalEditor, PASTE_COMMAND} from "lexical"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ChatMessageList, type SimpleChatMessage} from "../../src/chat-message"

afterEach(cleanup)

// jsdom has no ResizeObserver; the message's collapse button makes one.
vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        disconnect() {}
    },
)

const LARGE = Array.from({length: 1300}, (_, i) => `- Rule ${i}: use {{document}}`).join("\n")
const PROMPT = "first line\nsecond line\nlast line"

/** Pastes `LARGE` into the Markdown source view after `select` sets the selection. */
const paste = async (select: () => void) => {
    let text = PROMPT
    const Prompt = () => {
        const [messages, setMessages] = useState<SimpleChatMessage[]>([
            {role: "system", content: PROMPT},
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
    const {container} = render(<Prompt />)
    await waitFor(() => expect(container.querySelector("[contenteditable]")).not.toBeNull(), {
        timeout: 5000,
    })
    const editor = (
        container.querySelector("[contenteditable]") as HTMLElement & {
            __lexicalEditor: LexicalEditor
        }
    ).__lexicalEditor
    // The source view is one Markdown code block; it replaces the rich blocks after the first paint.
    await waitFor(() =>
        expect(editor.getEditorState().read(() => $isCodeNode($getRoot().getFirstChild()))).toBe(
            true,
        ),
    )
    await act(async () => {
        editor.update(select, {discrete: true})
        const event = Object.assign(new Event("paste", {cancelable: true}), {
            clipboardData: {getData: (type: string) => (type === "text/plain" ? LARGE : "")},
        })
        editor.dispatchCommand(PASTE_COMMAND, event as unknown as ClipboardEvent)
    })
    await waitFor(() => expect(text.length).toBeGreaterThan(PROMPT.length))
    return text
}

describe("a large paste into a prompt", () => {
    it("replaces the whole prompt when everything is selected", async () => {
        expect(
            await paste(() => {
                const root = $getRoot()
                root.select(0, root.getChildrenSize())
            }),
        ).toBe(LARGE)
    })

    it("lands at the caret, not at the end", async () => {
        expect(
            await paste(() => {
                $getRoot().selectStart()
            }),
        ).toBe(LARGE + PROMPT)
    })
})
