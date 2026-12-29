// @vitest-environment jsdom
import {createRef, useState} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    ComposerModelMenu,
    type ComposerModel,
} from "../../../../src/components/composer/ComposerModelMenu"
import {ComposerPlusMenu} from "../../../../src/components/composer/ComposerPlusMenu"

import {stubWindow} from "./media"

afterEach(cleanup)

const model: ComposerModel = {
    groups: [{key: "a", label: "Anthropic", options: [{value: "sonnet", label: "Sonnet 5.5"}]}],
    value: "sonnet",
    onPick: vi.fn(),
}

const ModelHost = () => {
    const [open, setOpen] = useState(false)
    return (
        <ComposerModelMenu
            model={model}
            open={open}
            onOpenChange={setOpen}
            anchorRef={createRef()}
            compact
            touch
            keyHints={false}
        />
    )
}

describe("the composer's menus on a phone", () => {
    it("open the model list as a bottom sheet with a handle, and the list takes focus", async () => {
        stubWindow({touch: true, compact: true})
        render(<ModelHost />)
        await act(async () => fireEvent.click(screen.getByRole("button", {name: /^Model:/})))
        const sheet = document.querySelector('[data-slot="menu-sheet"]')
        expect(sheet).not.toBeNull()
        expect(sheet?.contains(screen.getByRole("listbox"))).toBe(true)
        expect(document.activeElement).toBe(screen.getByRole("listbox"))
    })

    it("show no key hints on touch", async () => {
        stubWindow({touch: true, compact: true})
        render(<ModelHost />)
        await act(async () => fireEvent.click(screen.getByRole("button", {name: /^Model:/})))
        expect(screen.queryByText("move")).toBeNull()
    })

    it("open the + menu as a bottom sheet, with no key hints", async () => {
        stubWindow({touch: true, compact: true})
        render(
            <ComposerPlusMenu
                actions={{onUploadFiles: vi.fn()}}
                anchorRef={createRef()}
                compact
                touch
                keyHints={false}
            />,
        )
        await act(async () =>
            fireEvent.click(screen.getByRole("button", {name: "Add files and more"})),
        )
        const menu = screen.getByRole("menu")
        expect(document.querySelector('[data-slot="menu-sheet"]')?.contains(menu)).toBe(true)
        expect(menu.querySelector("kbd")).toBeNull()
    })
})
