/** The Files of a skill: Undo restores a file as it was, and no two files get one path. */
import {act, useEffect, useState} from "react"

import type {SkillFile} from "@agenta/skills"
import {PaneShell} from "@agenta/ui/pane"
import {defineView, useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)

import {EMPTY_SKILL_DRAFT} from "../../src/skillDraft"
import {SkillFilesPanel} from "../../src/SkillFilesPanel"
import {SkillPaneEditor} from "../../src/SkillPaneEditor"
import {useSkillFiles} from "../../src/useSkillFiles"

import {press, render, type, until} from "./domHelpers"

const FILES: SkillFile[] = [
    {path: "a.md", content: "A"},
    {path: "run.py", content: "print(1)", executable: true},
    {path: "z.md", content: "Z"},
]
let files: SkillFile[]
let open: string | null

const Editor = () => {
    const [draft, setDraft] = useState({...EMPTY_SKILL_DRAFT, files: FILES})
    const [shown, setShown] = useState(true)
    const state = useSkillFiles(draft, setDraft)
    const {setOpenPath} = state
    useEffect(() => setOpenPath("run.py"), [setOpenPath])
    files = draft.files
    open = state.current?.path ?? null
    return (
        <>
            <button
                onClick={() =>
                    state.updateFiles((all) => [...all, {path: "run.py", content: "new"}])
                }
            >
                add run.py
            </button>
            <button onClick={() => setShown(false)}>hide</button>
            {shown ? (
                <SkillFilesPanel
                    files={draft.files}
                    allowExecutable={false}
                    onAllowExecutable={state.setAllowExecutable}
                    readOnly={false}
                    openPath={open}
                    onOpen={setOpenPath}
                    onMove={state.move}
                    onRemove={state.remove}
                    onFiles={state.updateFiles}
                />
            ) : null}
        </>
    )
}
const Host = () => (
    <PaneShell layout={{kind: "docked", size: "regular"}}>
        <Editor />
    </PaneShell>
)

it("Undo puts a removed file back at its place, with its program mark", async () => {
    await render(<Host />)
    await press("Remove run.py")
    expect(files.map((file) => file.path)).toEqual(["a.md", "z.md"])
    expect(open).toBeNull()
    await press("Undo")
    expect(files).toEqual(FILES)
})

it("Undo still works once the panel gave its place to a file (a narrow pane)", async () => {
    await render(<Host />)
    await press("Remove run.py")
    await press("hide")
    await press("Undo")
    expect(files).toEqual(FILES)
})

it("Undo changes nothing when the path exists again", async () => {
    await render(<Host />)
    await press("Remove run.py")
    await press("add run.py")
    await press("Undo")
    expect(files.filter((file) => file.path === "run.py")).toEqual([
        {path: "run.py", content: "new"},
    ])
})

it("New file from the + menu keeps its name field once the menu has closed", async () => {
    // jsdom runs no animation: the exit motion holds the menu, and its focus return, for a while.
    const read = window.getComputedStyle.bind(window)
    vi.spyOn(window, "getComputedStyle").mockImplementation(
        (node, pseudo) =>
            new Proxy(read(node, pseudo), {
                get: (style, key) =>
                    key === "animationName" && node.matches("[role=menu]")
                        ? (node.getAttribute("data-state") ?? "none")
                        : Reflect.get(style, key),
            }),
    )
    vi.stubGlobal("CSS", {escape: (text: string) => text})
    const later = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
    await render(<Host />)
    await press("Add files")
    await press("New file")
    await later()
    const menu = document.querySelector('[role="menu"]')
    const end = Object.assign(new Event("animationend", {bubbles: true}), {animationName: "closed"})
    await act(async () => menu?.dispatchEvent(end))
    await later()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(menu?.isConnected).toBe(false)
    expect(document.activeElement?.getAttribute("aria-label")).toBe("File path")
})

it("a rename onto another file's name is refused; a free name moves the open file", async () => {
    await render(<Host />)
    await press("Rename run.py")
    const submit = async () => {
        const field = await until(() => document.querySelector('input[aria-label="File path"]'))
        await act(async () => {
            field.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}))
        })
    }
    await type('input[aria-label="File path"]', "a.md")
    await submit()
    expect(files).toEqual(FILES)
    expect(document.body.textContent).toContain("A file with this name already exists.")
    await type('input[aria-label="File path"]', "scripts/run.py")
    await submit()
    expect(files[1]).toEqual({...FILES[1], path: "scripts/run.py"})
    expect(open).toBe("scripts/run.py")
})

const editorView = defineView({
    id: "test.editor",
    apply: "on_save",
    Component: () => {
        const [draft, setDraft] = useState({...EMPTY_SKILL_DRAFT, files: FILES})
        return <SkillPaneEditor draft={draft} onChange={setDraft} hero={null} />
    },
})
const Opener = () => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(editorView, {}, {kind: "project"})}>open</button>
}

it.each(["scripts/notes.md", "scripts/notes.txt"])(
    "after Enter on a new name the caret is in the new file: %s",
    async (path) => {
        await render(
            <PaneShell layout={{kind: "docked", size: "regular"}}>
                <ViewStackHost rootTitle="Agent">
                    <Opener />
                </ViewStackHost>
            </PaneShell>,
        )
        await press("open")
        await press("Files")
        await press("Add files")
        await press("New file")
        await type('input[aria-label="File path"]', path)
        await act(async () => {
            document
                .querySelector('input[aria-label="File path"]')
                ?.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}))
        })
        await act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
        expect(document.activeElement?.tagName).toBe("TEXTAREA")
        expect(document.activeElement?.getAttribute("aria-label")).toBe(path)
    },
)
