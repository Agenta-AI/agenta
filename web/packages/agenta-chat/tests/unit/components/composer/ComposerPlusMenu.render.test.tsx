// @vitest-environment jsdom
import {createRef} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    ComposerPlusMenu,
    type ComposerPlusActions,
} from "../../../../src/components/composer/ComposerPlusMenu"

import {stubWindow} from "./media"

afterEach(cleanup)

const allActions = (): Required<Omit<ComposerPlusActions, "uploadBlockedReason">> => ({
    onUploadFiles: vi.fn(),
    onAddFolder: vi.fn(),
    onMention: vi.fn(),
    onCommands: vi.fn(),
})

const openSheet = async (actions: ComposerPlusActions) => {
    stubWindow({touch: true, compact: true})
    render(
        <ComposerPlusMenu
            actions={actions}
            anchorRef={createRef()}
            compact
            touch
            keyHints={false}
        />,
    )
    await act(async () => fireEvent.click(screen.getByRole("button", {name: "Add files and more"})))
}

describe("the + menu", () => {
    it("lists files, folder, mention and commands in two groups", async () => {
        await openSheet(allActions())
        expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual([
            expect.stringContaining("Upload files"),
            expect.stringContaining("Add a folder"),
            expect.stringContaining("Mention a file"),
            expect.stringContaining("Commands and skills"),
        ])
        expect(screen.getAllByRole("separator")).toHaveLength(1)
    })

    it("runs the picked row and closes", async () => {
        const actions = allActions()
        await openSheet(actions)
        await act(async () =>
            fireEvent.click(screen.getByRole("menuitem", {name: /Mention a file/})),
        )
        await waitFor(() => expect(actions.onMention).toHaveBeenCalledTimes(1))
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("drops the rows of a feature that is off", async () => {
        await openSheet({onMention: vi.fn()})
        expect(screen.getAllByRole("menuitem")).toHaveLength(1)
        expect(screen.queryByRole("separator")).toBeNull()
    })

    it("disables upload rows and says why", async () => {
        await openSheet({...allActions(), uploadBlockedReason: "Uploads are off for this agent"})
        const upload = screen.getByRole("menuitem", {name: /Upload files/})
        expect((upload as HTMLButtonElement).disabled).toBe(true)
        expect(upload.textContent).toContain("Uploads are off for this agent")
        const folder = screen.getByRole("menuitem", {name: /Add a folder/})
        expect((folder as HTMLButtonElement).disabled).toBe(true)
        expect(folder.textContent).toContain("Uploads are off for this agent")
    })

    it("moves between the sheet's rows with the arrow keys", async () => {
        await openSheet(allActions())
        const rows = screen.getAllByRole("menuitem")
        const menu = screen.getByRole("menu")
        act(() => rows[0].focus())
        fireEvent.keyDown(menu, {key: "ArrowDown"})
        expect(document.activeElement).toBe(rows[1])
        fireEvent.keyDown(menu, {key: "End"})
        expect(document.activeElement).toBe(rows[3])
        fireEvent.keyDown(menu, {key: "ArrowDown"})
        expect(document.activeElement).toBe(rows[0])
        fireEvent.keyDown(menu, {key: "ArrowUp"})
        expect(document.activeElement).toBe(rows[3])
    })

    it("draws nothing when every row is off", () => {
        stubWindow()
        const {container} = render(
            <ComposerPlusMenu
                actions={{}}
                anchorRef={createRef()}
                compact={false}
                touch={false}
                keyHints
            />,
        )
        expect(container.innerHTML).toBe("")
    })

    it("opens as a dropdown from the keyboard on desktop", async () => {
        stubWindow()
        render(
            <ComposerPlusMenu
                actions={allActions()}
                anchorRef={createRef()}
                compact={false}
                touch={false}
                keyHints
            />,
        )
        const trigger = screen.getByRole("button", {name: "Add files and more"})
        await act(async () => {
            trigger.focus()
            fireEvent.keyDown(trigger, {key: "Enter"})
        })
        expect(screen.getAllByRole("menuitem")).toHaveLength(4)
        expect(trigger.getAttribute("data-state")).toBe("open")
    })

    it("leaves focus in the field when the user clicked there to close it", async () => {
        stubWindow()
        render(
            <>
                <ComposerPlusMenu
                    actions={allActions()}
                    anchorRef={createRef()}
                    compact={false}
                    touch={false}
                    keyHints
                />
                <textarea aria-label="field" />
            </>,
        )
        const trigger = screen.getByRole("button", {name: "Add files and more"})
        const field = screen.getByRole("textbox", {name: "field"})
        await act(async () => {
            trigger.focus()
            fireEvent.keyDown(trigger, {key: "Enter"})
        })
        await act(async () => {
            fireEvent.pointerDown(field)
            field.focus()
        })
        expect(screen.queryByRole("menuitem")).toBeNull()
        expect(document.activeElement).toBe(field)
    })

    const openDesktop = async (actions: ComposerPlusActions) => {
        stubWindow()
        render(
            <>
                <ComposerPlusMenu
                    actions={actions}
                    anchorRef={createRef()}
                    compact={false}
                    touch={false}
                    keyHints
                />
                <textarea aria-label="field" />
            </>,
        )
        const trigger = screen.getByRole("button", {name: "Add files and more"})
        await act(async () => {
            trigger.focus()
            fireEvent.keyDown(trigger, {key: "Enter"})
        })
        return screen.getByRole("textbox", {name: "field"})
    }

    it("types @ and / only once the menu has closed, so the field keeps focus and its list stays open", async () => {
        let menuOpenWhenTyped: boolean | null = null
        const onCommands = vi.fn(() => {
            menuOpenWhenTyped = screen.queryByRole("menu") !== null
            screen.getByRole("textbox", {name: "field"}).focus()
        })
        const field = await openDesktop({...allActions(), onCommands})
        await act(async () =>
            fireEvent.keyDown(screen.getByRole("menuitem", {name: /Commands and skills/}), {
                key: "Enter",
            }),
        )
        await waitFor(() => expect(onCommands).toHaveBeenCalledTimes(1))
        expect(menuOpenWhenTyped).toBe(false)
        expect(document.activeElement).toBe(field)
    })

    it("keeps the hovered row active when the pointer leaves the menu", async () => {
        // jsdom has no PointerEvent, so Radix would see no mouse pointerType.
        class MousePointerEvent extends MouseEvent {
            pointerType = "mouse"
        }
        vi.stubGlobal("PointerEvent", MousePointerEvent)
        await openDesktop(allActions())
        const commands = screen.getByRole("menuitem", {name: /Commands and skills/})
        await act(async () => {
            fireEvent.pointerMove(commands)
        })
        expect(commands.hasAttribute("data-highlighted")).toBe(true)
        await act(async () => {
            fireEvent.pointerLeave(commands)
        })
        expect(commands.hasAttribute("data-highlighted")).toBe(true)
        vi.unstubAllGlobals()
    })
})
