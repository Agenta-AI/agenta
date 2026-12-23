/** @vitest-environment jsdom */
import {$isCodeNode} from "@lexical/code"
import {$isLinkNode} from "@lexical/link"
import {act, cleanup, render, waitFor} from "@testing-library/react"
import {$createParagraphNode, $createTextNode, $getRoot, type LexicalEditor} from "lexical"
import {afterEach, describe, expect, it, vi} from "vitest"

import {Editor, EditorProvider, SET_MARKDOWN_VIEW} from "../../src/editor"

afterEach(cleanup)

const renderEditor = async (value: string, view: "source" | "rendered") => {
    const onChange = vi.fn<(change: {textContent: string}) => void>()
    const {container} = render(
        <EditorProvider id="backslash-test" codeOnly={false} showToolbar={false}>
            <Editor
                id="backslash-test"
                codeOnly={false}
                showToolbar={false}
                initialValue={value}
                value={value}
                onChange={onChange}
            />
        </EditorProvider>,
    )
    const editor = await waitFor(
        () => {
            const root = container.querySelector("[contenteditable]") as HTMLElement & {
                __lexicalEditor: LexicalEditor
            }
            // Every loaded prompt ends with this line, so it marks the end of the load.
            if (value) expect(root.textContent).toContain("Last line")
            expect(root.__lexicalEditor.isEditable()).toBe(true)
            return root.__lexicalEditor
        },
        {timeout: 5000},
    )
    const isSource = () =>
        editor.getEditorState().read(() => {
            const first = $getRoot().getFirstChild()
            return $isCodeNode(first) && first.getLanguage() === "markdown"
        })
    // Dispatched until it takes effect: the markdown plugin can register after the first paint.
    const setView = (source: boolean) =>
        waitFor(
            async () => {
                await act(async () => {
                    editor.dispatchCommand(SET_MARKDOWN_VIEW, source)
                })
                expect(isSource()).toBe(source)
            },
            {timeout: 10000},
        )
    if (view === "source") await setView(true)
    return {editor, onChange, setView, saved: () => onChange.mock.lastCall?.[0].textContent}
}

const typeText = (editor: LexicalEditor, text: string) =>
    act(async () => {
        editor.update(() => {
            $getRoot().selectEnd().insertText(text)
        })
    })

const REPORTED = 'Match \\d+\\.\\d+ and C:\\temp, reply {\\"ok\\": true}'

const PROMPTS: Record<string, string> = {
    "a regular expression, a path and escaped JSON": REPORTED,
    "ordinary markdown characters": "user_id a*b [x] (y) # + - . ! ~ {z} 2 * 3 > 1 `",
    "typed markdown escapes": "\\*not bold\\* \\_x\\_ \\[y\\] \\# \\~ \\` \\| \\&",
    "double and trailing backslashes": "\\\\server\\\\share \\\\. a\\\\\\. end\\",
    "backslashes next to formatting": "**a\\.b** *c\\_d* \\\\*e* \\***f**",
    "backslashes in code": "Use `\\d+\\.\\d+` and `C:\\` now\n\n```\n\\d+\\.\\d+ \\\\ \\*\n```",
    "code at the start of a line": "`\\d\\.\\d \\\\\\d \\\\` \\. **`a\\.b`**",
    "backslashes in template variables": "{{a\\.b}} {% if x\\_y %} {# c\\*d #} {{user_id}}",
    "backslashes in blocks": "# a\\.b\n- c\\.d\n- 1. e\n- 1\\. f\n    - 2. g\n> h\\.i\n1\\. j",
    "backslashes in a table": "| a\\.b | c_d |\n| --- | --- |\n| `e\\.f` | \\*g\\* |",
    "backslashes in links":
        '[a\\.b](https://x.co/c\\_d "e\\"f\\.g") [h\\](https://x.co) [i\\\\](https://x.co)',
    "numeric character references": "&#39; \\&#39; `&#39;` &amp;",
}

describe("backslashes in a prompt", () => {
    for (const view of ["source", "rendered"] as const) {
        describe(`${view} view`, () => {
            it.each(Object.entries(PROMPTS))("saves typed text unchanged: %s", async (_, text) => {
                const {editor, saved} = await renderEditor("", view)
                // The caret of a pasted plain text line; block syntax is covered by the load case.
                const line = text.split("\n")[0]
                await typeText(editor, line)
                await waitFor(() => expect(saved()).toBe(line))
            })

            it.each(Object.entries(PROMPTS))("keeps loaded text on edit: %s", async (_, text) => {
                const {editor, saved} = await renderEditor(`${text}\n\nLast line`, view)
                await typeText(editor, " edited")
                await waitFor(() => expect(saved()).toBe(`${text}\n\nLast line edited`))
            })
        })
    }

    it("keeps the text when the view is switched back and forth", async () => {
        const {editor, saved, setView} = await renderEditor("", "rendered")
        await typeText(editor, REPORTED)
        await setView(true)
        await setView(false)
        await act(async () => {
            editor.update(() => {
                $getRoot().append($createParagraphNode().append($createTextNode("Edited.")))
            })
        })
        await waitFor(() => expect(saved()).toBe(`${REPORTED}\nEdited.`))
    })

    it.each([
        `${REPORTED} \\\\ \`a\\.b\` &#39;`,
        "`\\d\\.\\d \\\\\\d`",
        '[t](https://x.co "a\\.b")',
    ])(
        "keeps the backslashes of a large prompt edited in the rendered view: %s",
        async (line) => {
            const text = `${line}\n\n${"Some more words here.\n\n".repeat(2500)}Last line`
            const {editor, saved, setView} = await renderEditor(text, "source")
            await setView(false)
            await typeText(editor, " edited")
            await waitFor(() => expect(saved()).toContain("Last line edited"), {timeout: 10000})
            expect(saved()?.split("\n")[0]).toBe(line)
        },
        30000,
    )

    it("keeps the characters of a bare address in a large prompt", async () => {
        const text = `https://x.co/a\\_b https://x.co/q&#39; z\n\n${"Some more words here.\n\n".repeat(2500)}Last line`
        const {editor, saved, setView} = await renderEditor(text, "source")
        await setView(false)
        await typeText(editor, " edited")
        await waitFor(() => expect(saved()).toContain("Last line edited"), {timeout: 10000})
        // The HTML import writes a bare address as a link.
        expect(saved()?.split("\n")[0]).toBe(
            "[https://x.co/a\\_b](https://x.co/a%5C_b) [https://x.co/q&#39](https://x.co/q&#39); z",
        )
    }, 30000)

    // The sanitizer runs before the markers are cleared, so clearing must not build a new address.
    it.each(["java\uFDD0script:alert(1)", "java%EF%B7%90script:alert(1)", "javascript\\:alert(1)"])(
        "does not turn a link of a large prompt into a script link: %s",
        async (address) => {
            const text = `[a](${address})\n\n${"Some more words here.\n\n".repeat(2500)}Last line`
            const {editor, setView} = await renderEditor(text, "source")
            await setView(false)
            const urls = editor
                .getEditorState()
                .read(() =>
                    [...editor.getEditorState()._nodeMap.values()]
                        .filter($isLinkNode)
                        .map((link) => link.getURL()),
                )
            expect(urls.join()).not.toContain("javascript:")
        },
        30000,
    )
})
