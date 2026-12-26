// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DockMoreMenu, scopeSheetItems} from "../../src/patterns/dock"

afterEach(cleanup)

const renderSheet = (items: Parameters<typeof DockMoreMenu>[0]["items"]) =>
    render(
        <DockMoreMenu
            open
            onOpenChange={() => {}}
            sheet
            title="Slack · external server"
            mark={<span data-testid="mark" />}
            name="Slack"
            meta="external server"
            items={items}
            trigger={<button type="button">More</button>}
        />,
    )

describe("DockMoreMenu as a phone sheet", () => {
    it("heads the sheet with the mark, the name, the meta and a visible close", () => {
        renderSheet([{label: "Skip", onSelect: () => {}}])
        const sheet = screen.getByTestId("dock-sheet")
        expect(within(sheet).getByTestId("mark")).toBeTruthy()
        expect(within(sheet).getByText("external server").className).toContain("text-meta")
        const close = within(sheet).getByRole("button", {name: "Close"})
        expect(close.className).not.toContain("sr-only")
    })

    it("draws two-line rows 56px tall with a 32px icon tile and a body label", () => {
        renderSheet(scopeSheetItems("user", () => {}, "secret"))
        const row = screen.getByRole("button", {name: /Only you/})
        expect(row.className).toContain("min-h-14")
        expect(row.querySelector("[data-slot=icon-tile]")!.getAttribute("data-size")).toBe("32")
        expect(screen.getByText("Only you").className).toContain("text-body")
        expect(screen.getByText("Only your chats use it")).toBeTruthy()
        expect(row.getAttribute("aria-pressed")).toBe("true")
    })

    it("turns a toggle row on with one tap and closes", () => {
        const onSelect = vi.fn()
        const onOpenChange = vi.fn()
        render(
            <DockMoreMenu
                open
                onOpenChange={onOpenChange}
                sheet
                title="Slack"
                name="Slack"
                items={[
                    {
                        label: "Always allow",
                        description: "Asks before each use.",
                        toggle: true,
                        checked: false,
                        onSelect,
                    },
                ]}
                trigger={<button type="button">More</button>}
            />,
        )
        fireEvent.click(screen.getByRole("switch", {name: /Always allow/}))
        expect(onSelect).toHaveBeenCalledTimes(1)
        expect(onOpenChange).toHaveBeenCalledWith(false)
    })
})
