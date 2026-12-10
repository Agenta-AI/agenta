// @vitest-environment jsdom
import {PalettePanel} from "@agenta/editor/palette"
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {shortAge} from "../../../../src/hooks/useFilePalette"

import {stubWindow} from "./media"

afterEach(cleanup)

describe("the composer's states, as the design board draws them", () => {
    it("says what to do next when `/` matches nothing, with no key footer", () => {
        stubWindow()
        render(
            <PalettePanel
                listId="list"
                label="Commands"
                query="kk"
                sections={[{key: "commands", items: []}]}
                activeIndex={0}
                optionId={(i) => `opt-${i}`}
                onHover={() => {}}
                onSelect={() => {}}
                pickVerb="select"
                emptyText="No command or skill matches “kk”"
                emptyHint="Check the spelling, or delete “kk” to see them all."
            />,
        )
        const title = screen.getByText("No command or skill matches “kk”")
        expect(title.className).toContain("text-foreground")
        expect(screen.getByText("Check the spelling, or delete “kk” to see them all.")).toBeTruthy()
        expect(screen.queryByText("move")).toBeNull()
    })

    it("writes a Recent row's age with no 'ago'", () => {
        const now = Date.UTC(2026, 11, 10)
        expect(shortAge(now - 6 * 86_400_000, now)).toBe("6d")
        expect(shortAge(now - 15 * 3_600_000, now)).toBe("15h")
        expect(shortAge(now - 5 * 60_000, now)).toBe("5m")
        expect(shortAge(now, now)).toBe("1m")
    })
})
