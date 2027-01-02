// @vitest-environment jsdom
import {createRef, useState} from "react"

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

/** The menu with the state that its host holds. */
const Menu = ({actions}: {actions: ComposerPlusActions}) => {
    const [open, setOpen] = useState(false)
    return (
        <ComposerPlusMenu
            actions={actions}
            anchorRef={createRef()}
            keyHints
            open={open}
            onOpenChange={setOpen}
        />
    )
}

describe("the + menu", () => {
    it("draws nothing when every row is off", () => {
        stubWindow()
        const {container} = render(<Menu actions={{}} />)
        expect(container.innerHTML).toBe("")
    })

    it("opens as a dropdown from the keyboard on desktop", async () => {
        stubWindow()
        render(<Menu actions={allActions()} />)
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
                <Menu actions={allActions()} />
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
                <Menu actions={actions} />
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
