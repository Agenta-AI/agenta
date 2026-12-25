/** The Files of a skill: Undo restores a file as it was, and no two files get one path. */
import {act, useState} from "react"

import type {SkillFile} from "@agenta/skills"
import {PaneShell} from "@agenta/ui/pane"
import {expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)

import {SkillFilesPanel} from "../../src/SkillFilesPanel"

import {press, render, type, until} from "./domHelpers"

const FILES: SkillFile[] = [
    {path: "a.md", content: "A"},
    {path: "run.py", content: "print(1)", executable: true},
    {path: "z.md", content: "Z"},
]
let files: SkillFile[]
let open: string | null

const Host = () => {
    const [now, setNow] = useState(FILES)
    const [path, setPath] = useState<string | null>("run.py")
    files = now
    open = path
    return (
        <PaneShell layout={{kind: "docked", size: "regular"}}>
            <button onClick={() => setNow((all) => [...all, {path: "run.py", content: "new"}])}>
                add run.py
            </button>
            <SkillFilesPanel
                files={now}
                allowExecutable={false}
                readOnly={false}
                openPath={path}
                onOpen={setPath}
                onMoved={(from, to) => setPath((each) => (each === from ? to : each))}
                onFiles={setNow}
                onAllowExecutable={() => undefined}
            />
        </PaneShell>
    )
}

it("Undo puts a removed file back at its place, with its program mark", async () => {
    await render(<Host />)
    await press("Remove run.py")
    expect(files.map((file) => file.path)).toEqual(["a.md", "z.md"])
    expect(open).toBeNull()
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
