/** @vitest-environment jsdom */
import {act, cleanup, render} from "@testing-library/react"
import {$getRoot, KEY_TAB_COMMAND, type LexicalEditor, type TextNode} from "lexical"
import {afterEach, describe, expect, it} from "vitest"

import {RichChatInput} from "../../src/rich-chat-input"

afterEach(cleanup)

const pressTab = async (markdown: string) => {
    const {container} = render(
        <RichChatInput onSubmit={() => undefined} initialMarkdown={markdown} />,
    )
    const editable = container.querySelector("[contenteditable='true']") as HTMLElement & {
        __lexicalEditor: LexicalEditor
    }
    const editor = editable.__lexicalEditor
    await act(async () => {
        editor.update(() => ($getRoot().getLastDescendant() as TextNode).select(), {discrete: true})
    })
    const event = new KeyboardEvent("keydown", {key: "Tab", cancelable: true})
    await act(async () => {
        editor.dispatchCommand(KEY_TAB_COMMAND, event)
    })
    return {editable, event}
}

describe("Tab in the composer", () => {
    it("leaves the field from plain text, so keyboard focus can reach the dock", async () => {
        const {editable, event} = await pressTab("hello")
        expect(event.defaultPrevented).toBe(false)
        expect(editable.textContent).toBe("hello")
    })

    it("nests a list item", async () => {
        const {editable, event} = await pressTab("- one\n- two")
        expect(event.defaultPrevented).toBe(true)
        expect(editable.querySelector("ul ul, ol ol, li ul")).toBeTruthy()
    })
})

describe("Tab in a code block", () => {
    it("indents the code and keeps focus in the field", async () => {
        const {editable, event} = await pressTab("```\nconst a = 1\n```")
        expect(event.defaultPrevented).toBe(true)
        expect(editable.textContent).toContain("\t")
    })
})
