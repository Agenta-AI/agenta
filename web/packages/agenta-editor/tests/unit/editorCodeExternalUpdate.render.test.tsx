/** @vitest-environment jsdom */
/** Text from outside lands in a code editor that has the focus: it stays editable, with the caret on its line. */
import {act, cleanup, render, waitFor} from "@testing-library/react"
import {$getRoot, $getSelection, $isRangeSelection, type LexicalEditor} from "lexical"
import {afterEach, expect, it} from "vitest"

import {Editor, EditorProvider} from "../../src/editor"

afterEach(cleanup)

// jsdom has no layout; Lexical scrolls the caret into view.
Range.prototype.getBoundingClientRect = () => new DOMRect()

const view = (text: string) => (
    <EditorProvider id="external" codeOnly language="python" showToolbar={false}>
        <Editor
            id="external"
            codeOnly
            language="python"
            showToolbar={false}
            initialValue={text}
            exactText
            onChange={() => undefined}
        />
    </EditorProvider>
)

it("takes new text while it has the focus, and stays editable", async () => {
    const {container, rerender} = render(view("one\ntwo\nthree"))
    const element = await waitFor(() => {
        const found = container.querySelector("[contenteditable]")
        expect(found?.textContent).toContain("three")
        return found as HTMLElement & {__lexicalEditor: LexicalEditor}
    })
    const editor = element.__lexicalEditor
    await act(async () => {
        element.focus()
        editor.update(() => void $getRoot().getLastDescendant()?.selectEnd())
    })
    await act(async () => {
        rerender(view("one\n2\n3\n4"))
        await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(element.textContent).toContain("4")
    expect(editor.isEditable()).toBe(true)
    editor.read(() => {
        const selection = $getSelection()
        expect($isRangeSelection(selection) && selection.anchor.getNode().getTextContent()).toBe(
            "3",
        )
    })
})
