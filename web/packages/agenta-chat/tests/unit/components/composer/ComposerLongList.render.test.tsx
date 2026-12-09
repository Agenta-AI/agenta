// @vitest-environment jsdom
import {PalettePanel, type PaletteSection} from "@agenta/editor/palette"
import {act, cleanup, render} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it} from "vitest"

import {stubWindow} from "./media"

afterEach(cleanup)

// jsdom does no layout: a 296px box over 12 rows of 36px.
beforeEach(() => {
    stubWindow()
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {configurable: true, get: () => 296})
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {configurable: true, get: () => 12 * 36 + 28})
})

const agents: PaletteSection[] = [
    {
        key: "agents",
        title: "Agents",
        items: Array.from({length: 12}, (_, i) => ({key: `a${i}`, label: `Agent ${i}`, kind: "action" as const})),
    },
]

const draw = (activeIndex = 0) =>
    render(
        <PalettePanel
            listId="list"
            label="Agents"
            query=""
            sections={agents}
            activeIndex={activeIndex}
            optionId={(i) => `opt-${i}`}
            onHover={() => {}}
            onSelect={() => {}}
            pickVerb="switch"
        />,
    )

const scrollTo = async (list: HTMLElement, top: number) =>
    act(async () => {
        list.scrollTop = top
        list.dispatchEvent(new Event("scroll"))
    })

describe("a long list", () => {
    it("keeps its group label sticky over the rows", () => {
        draw()
        const label = document.querySelector('[role="presentation"]')
        expect(label?.className).toContain("sticky")
    })

    it("fades only the edges that hide more rows", async () => {
        draw()
        const list = document.querySelector<HTMLElement>('[role="listbox"]')
        if (!list) throw new Error("no list")
        expect(list.dataset.fade).toBe("bottom")
        await scrollTo(list, 80)
        expect(list.dataset.fade).toBe("both")
        await scrollTo(list, 12 * 36 + 28 - 296)
        expect(list.dataset.fade).toBe("top")
    })

    it("draws no fade when every row fits", async () => {
        Object.defineProperty(HTMLElement.prototype, "scrollHeight", {configurable: true, get: () => 200})
        draw()
        expect(document.querySelector<HTMLElement>('[role="listbox"]')?.dataset.fade).toBeUndefined()
    })
})
