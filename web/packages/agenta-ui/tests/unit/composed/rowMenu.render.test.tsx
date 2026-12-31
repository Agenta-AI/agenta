// @vitest-environment jsdom
import {useRef, type ReactNode} from "react"

import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {RowMenuItems} from "../../../src/composed"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../../../src/primitives/dropdown-menu"

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const Menu = ({children}: {children: ReactNode}) => (
    <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>{children}</DropdownMenuContent>
    </DropdownMenu>
)

const openMenu = () => {
    const trigger = screen.getByRole("button", {name: "More"})
    trigger.focus()
    fireEvent.keyDown(trigger, {key: "Enter"})
    return trigger
}

describe("DropdownMenuItem takesFocus", () => {
    const Rename = ({takesFocus}: {takesFocus: boolean}) => {
        const field = useRef<HTMLInputElement>(null)
        return (
            <>
                <Menu>
                    <DropdownMenuItem
                        takesFocus={takesFocus}
                        onSelect={() => field.current?.focus()}
                    >
                        Rename
                    </DropdownMenuItem>
                </Menu>
                <input ref={field} aria-label="Name" />
            </>
        )
    }
    const pickRename = async () => {
        const trigger = openMenu()
        fireEvent.click(await screen.findByRole("menuitem", {name: "Rename"}))
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
        // The menu gives the focus back one task after it closes.
        await new Promise((resolve) => setTimeout(resolve, 20))
        return trigger
    }

    it("leaves the focus where the pick put it, not on the trigger", async () => {
        render(<Rename takesFocus />)
        await pickRename()
        expect(document.activeElement).toBe(screen.getByRole("textbox", {name: "Name"}))
    })

    it("any other pick gives the focus back to the trigger", async () => {
        render(<Rename takesFocus={false} />)
        const trigger = await pickRename()
        expect(document.activeElement).toBe(trigger)
    })
})

describe("RowMenuItem startsGroup", () => {
    const item = (label: string, startsGroup?: boolean) => ({
        key: label,
        label,
        startsGroup,
        onSelect: () => undefined,
    })
    /** The rows and lines of the menu, top to bottom. */
    const rows = () =>
        [...screen.getByRole("menu").querySelectorAll('[role="menuitem"], [role="separator"]')].map(
            (node) => (node.getAttribute("role") === "separator" ? "line" : node.textContent),
        )

    it("draws a line over the row", () => {
        render(
            <Menu>
                <RowMenuItems items={[item("Open"), item("Copy path", true), item("Download")]} />
            </Menu>,
        )
        openMenu()
        expect(rows()).toEqual(["Open", "line", "Copy path", "Download"])
    })

    it("draws no line over the first row", () => {
        render(
            <Menu>
                <RowMenuItems items={[item("Open", true), item("Download")]} />
            </Menu>,
        )
        openMenu()
        expect(rows()).toEqual(["Open", "Download"])
    })
})
