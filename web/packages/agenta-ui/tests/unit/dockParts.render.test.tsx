// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {DiffBox, DockRow, PayBox} from "../../src/patterns/dock"

afterEach(cleanup)

describe("PayBox", () => {
    it("is one button that opens the whole text and the details", () => {
        render(
            <PayBox
                label="Message"
                text="Release 4.12 is out."
                details={[{label: "Channel", value: "#eng-releases"}]}
                opens
            />,
        )
        const box = screen.getByRole("button", {name: /Message/})
        expect(box.getAttribute("aria-expanded")).toBe("false")
        expect(screen.getByText("Release 4.12 is out.").className).toContain("line-clamp-2")
        fireEvent.click(box)
        expect(box.getAttribute("aria-expanded")).toBe("true")
        expect(screen.getByText("Release 4.12 is out.").className).not.toContain("line-clamp-2")
        expect(screen.getByText("#eng-releases")).toBeTruthy()
    })

    it("is a plain box when it does not open", () => {
        render(<PayBox label="Message" text="Hello" />)
        expect(screen.queryByRole("button")).toBeNull()
        expect(screen.getByText("Hello")).toBeTruthy()
    })
})

describe("DockRow note", () => {
    it("draws the note inside the row, under the label", () => {
        render(<DockRow label="Tools" note={<span>Runs without asking</span>} onClick={() => {}} />)
        const row = screen.getByRole("button", {name: /Tools/})
        expect(row.contains(screen.getByText("Runs without asking"))).toBe(true)
    })
})

describe("DiffBox", () => {
    it("puts ⋯ in the gutter of a folded run", () => {
        const {container} = render(<DiffBox lines={[{kind: "fold", text: "12 unchanged lines"}]} />)
        const gutter = container.querySelector('[data-gutter="fold"]')
        expect(gutter?.querySelector("svg")).toBeTruthy()
        expect(screen.getByText("12 unchanged lines")).toBeTruthy()
    })

    it("scrolls only with a maxHeight, so an inline diff never traps the dock body's wheel", () => {
        const lines = [{kind: "add" as const, text: "a"}]
        const inline = render(<DiffBox lines={lines} />).container.firstElementChild
        expect(inline?.className).not.toMatch(/overflow-auto|ag-list-fade/)
        cleanup()
        const tall = render(<DiffBox lines={lines} maxHeight={300} />).container.firstElementChild
        expect(tall?.className).toMatch(/overflow-auto/)
    })
})
