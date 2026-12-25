// @vitest-environment jsdom
import {PalettePanel} from "@agenta/editor/palette"
import {formatShortAge} from "@agenta/i18n"
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {stubWindow} from "./media"

afterEach(cleanup)

describe("the composer's states, as the design board draws them", () => {
    it("keeps the menu's shape when `/` matches nothing: the label, one muted row, no footer", () => {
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
                emptyLabel="Commands and skills"
            />,
        )
        expect(screen.getByText("Commands and skills")).toBeTruthy()
        const row = screen.getByText("No command or skill matches “kk”")
        expect(row.className).toContain("text-muted-foreground")
        expect(row.querySelector(".bg-secondary svg")).toBeTruthy()
        expect(screen.queryByText("move")).toBeNull()
    })

    it("writes a Recent row's age with no 'ago'", () => {
        const now = Date.UTC(2026, 11, 10)
        expect(formatShortAge(now - 6 * 86_400_000, now)).toBe("6d")
        expect(formatShortAge(now - 15 * 3_600_000, now)).toBe("15h")
        expect(formatShortAge(now - 5 * 60_000, now)).toBe("5m")
        expect(formatShortAge(now, now)).toBe("1m")
    })
})
