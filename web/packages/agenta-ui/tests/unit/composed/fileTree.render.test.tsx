// @vitest-environment jsdom
import {useState} from "react"

import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {FileTree, type FileTreeEdit, type FileTreeEditing} from "../../../src/composed"

afterEach(cleanup)

const FILES = [
    {path: "scripts/route.py"},
    {path: "notes.md"},
    {path: "SKILL.md", pinned: true as const},
    {path: "scripts/lib/api.py"},
]
const editingOf = (patch: Partial<FileTreeEditing> = {}): FileTreeEditing => ({
    edit: null,
    onEdit: vi.fn(),
    check: () => null,
    onSubmit: vi.fn(),
    onRemove: vi.fn(),
    onMove: vi.fn(),
    labels: {
        rename: (name) => `Rename ${name}`,
        remove: (name) => `Remove ${name}`,
        newFileIn: (folder) => `New file in ${folder}`,
        name: "File name",
        placeholder: "path/file.md",
    },
    ...patch,
})
const renderTree = (editing?: FileTreeEditing, onOpen = vi.fn()) => {
    render(
        <FileTree
            files={FILES}
            selected="SKILL.md"
            onOpen={onOpen}
            aria-label="Files"
            editing={editing}
        />,
    )
    return onOpen
}
/** A tree whose caller adds the new file, with the name field open at the top. */
const EditingTree = () => {
    const [files, setFiles] = useState(FILES)
    const [edit, setEdit] = useState<FileTreeEdit | null>({kind: "new", folder: ""})
    const editing = editingOf({
        edit,
        onEdit: setEdit,
        onSubmit: (path) => {
            setEdit(null)
            setFiles((current) => [...current, {path}])
        },
    })
    return (
        <FileTree
            files={files}
            selected="SKILL.md"
            onOpen={vi.fn()}
            aria-label="Files"
            editing={editing}
        />
    )
}
const paths = () =>
    screen.getAllByRole("treeitem").map((row) => (row as HTMLElement).dataset.treePath)
const press = (key: string) => fireEvent.keyDown(document.activeElement!, {key})
const focused = () => (document.activeElement as HTMLElement).dataset.treePath

describe("FileTree", () => {
    it("shows the pinned file, then files, then folders, with one tab stop", () => {
        renderTree()
        expect(paths()).toEqual([
            "SKILL.md",
            "notes.md",
            "scripts",
            "scripts/route.py",
            "scripts/lib",
            "scripts/lib/api.py",
        ])
        expect(
            screen.getAllByRole("treeitem").filter((row) => (row as HTMLElement).tabIndex === 0),
        ).toHaveLength(1)
    })

    it("arrows move and fold; Enter opens a file", () => {
        const onOpen = renderTree()
        screen.getAllByRole("treeitem")[0].focus()
        press("ArrowDown")
        press("Enter")
        expect(onOpen).toHaveBeenCalledWith("notes.md")
        press("ArrowDown")
        press("ArrowLeft")
        expect(paths()).toEqual(["SKILL.md", "notes.md", "scripts"])
        press("ArrowRight")
        press("ArrowRight")
        expect(focused()).toBe("scripts/route.py")
        press("ArrowLeft")
        expect(focused()).toBe("scripts")
    })

    it("F2 and Delete work on a file, never on the pinned one, and not read only", () => {
        const editing = editingOf()
        renderTree(editing)
        screen.getAllByRole("treeitem")[0].focus()
        press("F2")
        press("Delete")
        expect(editing.onEdit).not.toHaveBeenCalled()
        expect(editing.onRemove).not.toHaveBeenCalled()
        press("ArrowDown")
        press("F2")
        press("Delete")
        expect(editing.onEdit).toHaveBeenCalledWith({kind: "rename", path: "notes.md"})
        expect(editing.onRemove).toHaveBeenCalledWith("notes.md")
        cleanup()
        renderTree()
        expect(screen.queryByRole("button", {name: "Remove notes.md"})).toBeNull()
    })

    it("a click in the tree ends the open field and still does its own work", () => {
        render(<EditingTree />)
        const add = () => screen.getByRole("button", {name: "New file in scripts"})
        const field = () => screen.queryByLabelText<HTMLInputElement>("File name")
        // The press must not blur the field: the rows would move from under the pointer.
        expect(fireEvent.mouseDown(add())).toBe(false)
        fireEvent.click(add())
        expect(field()?.value).toBe("scripts/")
        // The same folder again: a new field, that still ends.
        fireEvent.click(add())
        fireEvent.keyDown(field()!, {key: "Escape"})
        expect(field()).toBeNull()
    })

    it("a new file leaves the focus to the caller that opens it; Escape gives it to the open file", async () => {
        render(<EditingTree />)
        const enter = screen.getByLabelText("File name")
        fireEvent.change(enter, {target: {value: "docs.md"}})
        fireEvent.keyDown(enter, {key: "Enter"})
        await new Promise((resolve) => setTimeout(resolve, 60))
        expect(paths()).toContain("docs.md")
        expect(focused()).toBeUndefined()
        cleanup()
        render(<EditingTree />)
        fireEvent.keyDown(screen.getByLabelText("File name"), {key: "Escape"})
        await waitFor(() => expect(focused()).toBe("SKILL.md"))
    })

    it("a name that does not pass keeps the field with its error", () => {
        const editing = editingOf({
            edit: {kind: "rename", path: "notes.md"},
            check: (path) => (path === "SKILL.md" ? "That name is taken" : null),
        })
        renderTree(editing)
        const field = screen.getByLabelText("File name")
        fireEvent.change(field, {target: {value: "SKILL.md"}})
        fireEvent.keyDown(field, {key: "Enter"})
        expect(screen.getByText("That name is taken")).toBeTruthy()
        expect(editing.onSubmit).not.toHaveBeenCalled()
        fireEvent.change(field, {target: {value: "docs/notes.md"}})
        fireEvent.keyDown(field, {key: "Enter"})
        expect(editing.onSubmit).toHaveBeenCalledWith("docs/notes.md", editing.edit)
    })
})
