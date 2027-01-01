// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import type {ComposerPlusActions} from "../../../../src/components/composer/ComposerPlusMenu"
import {
    ComposerPlusSheet,
    type PlusSheetLevel,
} from "../../../../src/components/composer/ComposerPlusSheet"
import type {ComposerModel} from "../../../../src/components/composer/ModelList"

import {stubWindow} from "./media"

const model: ComposerModel = {
    groups: [
        {
            key: "a",
            label: "Anthropic",
            options: [
                {value: "sonnet", label: "Sonnet 5.5"},
                {value: "opus", label: "Opus 5.5"},
            ],
        },
    ],
    value: "sonnet",
    onPick: vi.fn(),
}

const allActions = () => ({
    onUploadFiles: vi.fn(),
    onAddFolder: vi.fn(),
    onMention: vi.fn(),
})

const Sheet = ({
    actions,
    model,
    from = null,
}: {
    actions: ComposerPlusActions
    model?: ComposerModel
    from?: PlusSheetLevel | null
}) => {
    const [level, setLevel] = useState<PlusSheetLevel | null>(from)
    return (
        <ComposerPlusSheet actions={actions} model={model} level={level} onLevelChange={setLevel} />
    )
}

// A tap waits 300ms after the sheet changed; the tests move the clock instead of waiting.
let now = 0
const settle = () => {
    now += 1000
}
const tap = async (name: string | RegExp, role = "menuitem") => {
    settle()
    await act(async () => fireEvent.click(screen.getByRole(role, {name}), {detail: 1}))
}
const escape = async () => {
    await act(async () =>
        fireEvent.keyDown(document.activeElement ?? document.body, {key: "Escape"}),
    )
}
const open = async (props: Parameters<typeof Sheet>[0]) => {
    render(<Sheet {...props} />)
    await tap("Add files and more", "button")
}

beforeEach(() => {
    now = 1000
    vi.spyOn(performance, "now").mockImplementation(() => now)
    stubWindow({touch: true, compact: true})
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

const rows = () => screen.getAllByRole("menuitem").map((row) => row.textContent ?? "")

describe("the + sheet of a phone", () => {
    it("lists files, folder and mention, then the model with its name", async () => {
        await open({actions: allActions(), model})
        expect(rows()).toEqual([
            expect.stringContaining("Upload files"),
            expect.stringContaining("Add a folder"),
            expect.stringContaining("Mention a file"),
            expect.stringMatching(/Model.*Sonnet 5\.5/),
        ])
    })

    it("has no Model row where the host has no model to pick", async () => {
        await open({actions: allActions()})
        expect(rows().some((row) => row.startsWith("Model"))).toBe(false)
    })

    it("says why an upload is off", async () => {
        await open({actions: {...allActions(), uploadBlockedReason: "Uploads are off"}})
        const upload = screen.getByRole<HTMLButtonElement>("menuitem", {name: /Upload files/})
        expect(upload.disabled).toBe(true)
        expect(upload.textContent).toContain("Uploads are off")
    })

    it("runs the picked row and closes", async () => {
        const actions = allActions()
        await open({actions, model})
        await tap(/Mention a file/)
        await waitFor(() => expect(actions.onMention).toHaveBeenCalledTimes(1))
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("opens the models in the same sheet, and Back returns to the list", async () => {
        await open({actions: allActions(), model})
        await tap(/^Model/)
        expect(screen.queryByRole("menu")).toBeNull()
        expect(document.activeElement).toBe(screen.getByRole("listbox"))
        expect(document.querySelectorAll('[data-slot="menu-sheet"]')).toHaveLength(1)
        await tap(/back/i, "button")
        expect(screen.getByRole("menu")).toBeTruthy()
    })

    it("steps back on Escape when the Model row opened it, and then closes", async () => {
        await open({actions: allActions(), model})
        await tap(/^Model/)
        await escape()
        expect(screen.getByRole("menu")).toBeTruthy()
        await escape()
        expect(document.querySelector('[data-slot="menu-sheet"][data-state="open"]')).toBeNull()
    })

    it("closes at once on Escape when /model opened it", async () => {
        render(<Sheet actions={allActions()} model={model} from="model" />)
        await escape()
        expect(screen.queryByRole("menu")).toBeNull()
        expect(document.querySelector('[data-slot="menu-sheet"][data-state="open"]')).toBeNull()
    })

    it("drops the second tap of a double tap, which lands on a row that just appeared", async () => {
        const actions = allActions()
        await open({actions, model})
        await act(async () =>
            fireEvent.click(screen.getByRole("menuitem", {name: /Upload files/}), {detail: 1}),
        )
        expect(actions.onUploadFiles).not.toHaveBeenCalled()
        await tap(/Upload files/)
        await waitFor(() => expect(actions.onUploadFiles).toHaveBeenCalledTimes(1))
    })

    it("moves between the rows with the arrow keys", async () => {
        await open({actions: allActions(), model})
        const items = screen.getAllByRole("menuitem")
        act(() => items[0].focus())
        fireEvent.keyDown(items[0], {key: "End"})
        expect(document.activeElement).toBe(items[3])
        fireEvent.keyDown(items[3], {key: "ArrowDown"})
        expect(document.activeElement).toBe(items[0])
    })
})
