// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {FilterMenuFlatPanel} from "../../src/data/filter-menu/FilterMenuFlatPanel"

afterEach(cleanup)

it("shows every section's options, and the arrows walk across the sections", () => {
    const onStatus = vi.fn()
    const options = (...values: string[]) => values.map((value) => ({value, label: value}))
    render(
        <FilterMenuFlatPanel
            sections={[
                {
                    key: "type",
                    label: "Type",
                    value: "All",
                    options: options("All", "Schedule"),
                    onChange: vi.fn(),
                },
                {
                    key: "status",
                    label: "Status",
                    value: "On",
                    options: options("On", "Paused"),
                    onChange: onStatus,
                },
            ]}
            onReset={vi.fn()}
            resetDisabled
        />,
    )
    const last = within(screen.getByRole("listbox", {name: "Type"})).getByText("Schedule")
    const status = within(screen.getByRole("listbox", {name: "Status"}))
    last.closest("button")?.focus()
    fireEvent.keyDown(document.activeElement!, {key: "ArrowDown"})
    expect(document.activeElement).toBe(status.getByRole("option", {name: "On"}))
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true")
    fireEvent.click(status.getByText("Paused"))
    expect(onStatus).toHaveBeenCalledWith("Paused")
    // Reset is off, so the arrows go around it.
    fireEvent.keyDown(status.getByRole("option", {name: "Paused"}), {key: "ArrowDown"})
    expect(screen.getByRole("button", {name: "Reset"}).hasAttribute("disabled")).toBe(true)
})
