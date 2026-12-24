// @vitest-environment jsdom
import {createEditor} from "lexical"
import {describe, expect, it} from "vitest"

import {MentionChipNode} from "../../src/rich-chat-input/nodes/MentionChipNode"

const textOf = (value: string, chip: "file" | "skill" = "file") => {
    const editor = createEditor({
        nodes: [MentionChipNode],
        onError: (e) => {
            throw e
        },
    })
    let text = ""
    editor.update(
        () => {
            const node = new MentionChipNode(chip, value, value)
            text = node.getTextContent()
            expect(node.exportDOM(editor).element?.textContent).toBe(text)
        },
        {discrete: true},
    )
    return text
}

describe("mention chip text", () => {
    it("wraps a plain path in one backtick", () => {
        expect(textOf("notes/a.md")).toBe("@`notes/a.md`")
    })
    it("fences a path that holds backticks with a longer run", () => {
        expect(textOf("notes/a`b.md")).toBe("@`` notes/a`b.md ``")
    })
    it("leaves a skill bare", () => {
        expect(textOf("/review", "skill")).toBe("/review")
    })
})
