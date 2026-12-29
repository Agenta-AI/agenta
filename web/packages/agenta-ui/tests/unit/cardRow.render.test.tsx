// @vitest-environment jsdom
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {CardRow} from "../../src/composed/layout/card-row"

afterEach(cleanup)

const row = () => screen.getByRole("button", {name: "Open notes.md"}).parentElement!

describe("CardRow states, as the transcript board draws a file card", () => {
    it("an open file has the selected fill, also on hover, not the hover fill", () => {
        render(
            <CardRow title="notes.md" onOpen={() => undefined} openLabel="Open notes.md" current />,
        )
        expect(row().className).toContain("bg-selected")
        expect(row().className).not.toContain("bg-accent")
    })

    it("a closed file takes the hover fill", () => {
        render(<CardRow title="notes.md" onOpen={() => undefined} openLabel="Open notes.md" />)
        expect(row().className).toContain("hover:bg-accent")
        // The same fill and the same motion as a row in a list.
        expect(row().className).toContain("duration-fast ease-out")
    })

    it("endOnHover shows the action on hover and on keyboard focus anywhere in the row, with a fade", () => {
        render(
            <CardRow
                title="notes.md"
                onOpen={() => undefined}
                openLabel="Open notes.md"
                end={<button type="button">Download</button>}
                endOnHover
            />,
        )
        const end = screen.getByRole("button", {name: "Download"}).parentElement!
        expect(end.className).toContain("group-hover/card-row:opacity-100")
        expect(end.className).toContain("group-focus-within/card-row:opacity-100")
        expect(end.className).toContain("transition-opacity")
    })
})
