import {describe, expect, it} from "vitest"

import {fileChanges, foldDiff, type FileDiffLine} from "../../../src/model/fileChange"

const call = (name: string, input: unknown, state = "output-available") => ({
    type: `tool-${name}`,
    toolCallId: name,
    state,
    input,
})
const marks = (lines: FileDiffLine[]) =>
    lines.map((line) =>
        line.kind === "gap" ? "…" : `${{add: "+", remove: "-", same: " "}[line.kind]}${line.text}`,
    )

describe("fileChanges", () => {
    it("reads an edit as the lines that changed", () => {
        const [change] = fileChanges([
            call("Edit", {file_path: "a.md", old_string: "a\nb\nc", new_string: "a\nB\nB2\nc"}),
        ])
        expect(change).toMatchObject({path: "a.md", op: "edit", added: 2, removed: 1})
        expect(change.diff.kind === "lines" && marks(change.diff.lines)).toEqual([
            " a",
            "-b",
            "+B",
            "+B2",
            " c",
        ])
    })

    it("keeps a file created in the turn new, and adds up its later edits", () => {
        const changes = fileChanges([
            call("write", {path: "a.md", content: "one\ntwo\n"}),
            call("edit", {path: "a.md", edits: [{oldText: "one", newText: "1"}]}),
            call("delete_file", {path: "old.md"}),
        ])
        expect(changes.map(({path, op, added, removed}) => [path, op, added, removed])).toEqual([
            ["a.md", "write", 3, 1],
            ["old.md", "delete", 0, 0],
        ])
    })

    it.each([
        ["too_large", call("write", {path: "a", content: "x\n".repeat(3000)})],
        ["binary", call("write", {path: "a", content: "\u0000x"})],
        ["unreadable", call("apply_patch", {path: "a"})],
        ["none", call("move_file", {source: "b", destination: "a"})],
    ])("says why no diff can open: %s", (kind, part) => {
        expect(fileChanges([part])[0].diff.kind).toBe(kind)
    })

    it("a renamed file is one file, with what the run did under its old name", () => {
        const rename = call("rename_file", {old_path: "a.md", new_path: "b.md"})
        const edit = (file_path: string) =>
            call("Edit", {file_path, old_string: "a", new_string: "b"})
        expect(
            fileChanges([call("Write", {file_path: "a.md", content: "one"}), rename]),
        ).toMatchObject([{path: "b.md", op: "write", added: 1}])
        const changes = fileChanges([edit("a.md"), rename, edit("b.md")])
        expect(changes).toMatchObject([
            {path: "b.md", from: "a.md", op: "rename", added: 2, removed: 2},
        ])
    })

    it("ignores a call that did not finish", () => {
        expect(fileChanges([call("write", {path: "a", content: "x"}, "output-error")])).toEqual([])
    })
})

it("folds a long unchanged run and keeps every line inside the fold", () => {
    const same = (text: number): FileDiffLine => ({kind: "same", text: `${text}`, number: null})
    const lines: FileDiffLine[] = [
        {kind: "add", text: "x", number: null},
        ...Array.from({length: 20}, (_, at) => same(at)),
        {kind: "add", text: "y", number: null},
    ]
    const folded = foldDiff(lines)
    const open = folded.flatMap((line) => (line.kind === "fold" ? line.lines : [line]))
    expect(folded.length).toBeLessThan(lines.length)
    expect(open).toEqual(lines)
})
