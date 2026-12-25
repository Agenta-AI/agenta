/** @vitest-environment jsdom */
import {act, cleanup, render, waitFor} from "@testing-library/react"
import {$getRoot, type LexicalEditor} from "lexical"
import {afterEach, describe, expect, it} from "vitest"

import {Editor, EditorProvider, TabLeavesPlugin} from "../../src/editor"

afterEach(cleanup)
// jsdom has no layout; Lexical scrolls the caret into view.
Range.prototype.getBoundingClientRect ??= () => new DOMRect()

const LIST = "- one\n- two"
const CODE = "```\nconst a = 1\n```"
const TABLE = "| Step | Detail |\n| --- | --- |\n| Fallback | last |\n"

/** A document with the caret after `word`, and the keys a person presses in it. */
const open = async (markdown: string, word: string, tabLeaves = true) => {
    const {container} = render(
        <EditorProvider id="tab-test" codeOnly={false} showToolbar={false}>
            <Editor
                id="tab-test"
                noProvider
                codeOnly={false}
                showToolbar={false}
                initialValue={markdown}
                value={markdown}
            />
            {tabLeaves ? <TabLeavesPlugin /> : null}
        </EditorProvider>,
    )
    await waitFor(() => expect(container.textContent).toContain(word), {timeout: 5000})
    const field = container.querySelector("[contenteditable]") as HTMLElement & {
        __lexicalEditor: LexicalEditor
    }
    field.focus()
    const putCaret = (offset?: number) =>
        act(async () =>
            field.__lexicalEditor.update(
                () =>
                    $getRoot()
                        .getAllTextNodes()
                        .find((node) => node.getTextContent().includes(word))
                        ?.select(offset, offset),
                {discrete: true},
            ),
        )
    await putCaret()
    /** True when the editor keeps the key; false leaves it to the browser and the pane. */
    const press = async (key: string, shiftKey = false) => {
        const event = new KeyboardEvent("keydown", {
            key,
            shiftKey,
            bubbles: true,
            cancelable: true,
        })
        await act(async () => void field.dispatchEvent(event))
        return event.defaultPrevented
    }
    return {field, press, putCaret}
}

describe("Tab in a document whose host lets it leave", () => {
    it("leaves from plain text both ways, and changes nothing", async () => {
        const {field, press} = await open("hello", "hello")
        expect(await press("Tab")).toBe(false)
        expect(await press("Tab", true)).toBe(false)
        expect(field.textContent).toBe("hello")
    })

    it.each([
        ["a list item", LIST, "two"],
        ["a code block", CODE, "const"],
        ["a table cell", TABLE, "Fallback"],
    ])("stays in %s, and Escape then Tab leaves", async (_label, markdown, word) => {
        const {field, press} = await open(markdown, word)
        expect(await press("Tab")).toBe(true)
        const text = field.textContent
        // The first Escape releases Tab; the view must not close on it.
        expect(await press("Escape")).toBe(true)
        expect(document.activeElement).toBe(field)
        expect(await press("Shift", true)).toBe(false)
        expect(await press("Tab", true)).toBe(false)
        expect(field.textContent).toBe(text)
    })

    it("nests a list item with the caret inside its text, and types no tab", async () => {
        const {field, press, putCaret} = await open(LIST, "two")
        await putCaret(1)
        expect(await press("Tab")).toBe(true)
        expect(field.textContent).toBe("onetwo")
        expect(field.querySelector("li li")?.textContent).toBe("two")
        await putCaret(1)
        expect(await press("Tab", true)).toBe(true)
        expect(field.querySelector("li li")).toBeNull()
    })

    it("an Escape for the view leaves the focus in the text, to come back to after a question", async () => {
        const {field, press} = await open("hello", "hello")
        expect(await press("Escape")).toBe(false)
        expect(document.activeElement).toBe(field)
    })

    it("a second Escape is the view's, and typing takes Tab back", async () => {
        const {press} = await open(LIST, "two")
        await press("Escape")
        expect(await press("Escape")).toBe(false)
        await press("Escape")
        await press("ArrowLeft")
        expect(await press("Tab")).toBe(true)
    })

    it("Escape in plain text stays the view's", async () => {
        const {press} = await open("hello", "hello")
        expect(await press("Escape")).toBe(false)
    })
})

it("Tab still indents in an editor without the plugin", async () => {
    const {press} = await open("hello", "hello", false)
    expect(await press("Tab")).toBe(true)
})
