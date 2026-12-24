import {cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {DockShell, DockStack, useDockSlot} from "../../../src/dock"

import {dockEntry} from "./renderDock"

/** Gives every `[data-dock-stack]` this width, as layout would. */
const stackWidth = (width: number) =>
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement,
    ) {
        const w = this.hasAttribute("data-dock-stack") ? width : 0
        return {width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, x: 0, y: 0} as DOMRect
    })

/** A window that is (or is not) a phone: every `max-width` query matches when it is. */
const phoneWindow = (phone: boolean) =>
    vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string) =>
            ({
                matches: phone && query.includes("max-width"),
                media: query,
                addEventListener: () => {},
                removeEventListener: () => {},
            }) as unknown as MediaQueryList,
    )

const SheetDock = () => {
    const slot = useDockSlot()
    return (
        <DockShell
            mark={<span />}
            title={slot.name}
            meta="another session"
            sheet={[{label: "Always allow", onSelect: () => {}, checked: false, toggle: true}]}
            actions={[{label: "Approve", role: "primary", onPress: () => {}}]}
        >
            <p>body</p>
        </DockShell>
    )
}

const DismissDock = () => {
    const slot = useDockSlot()
    return (
        <DockShell
            mark={<span />}
            title={slot.name}
            actions={[
                {label: "Skip", role: "dismiss", variant: "ghost", onPress: () => {}},
                {label: "Send answer", role: "primary", onPress: () => {}},
            ]}
        />
    )
}

const entries = (keys: string[]) =>
    keys.map((key) => dockEntry(key, () => <SheetDock />, {name: key}))

beforeEach(() => {
    if (!window.matchMedia) window.matchMedia = (() => ({})) as never
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe("dock layout from the stack's own width", () => {
    it("draws the compact layout in a narrow pane on a desktop window, with a dropdown, not a sheet", () => {
        phoneWindow(false)
        stackWidth(320)
        render(<DockStack entries={entries(["A", "B", "C", "D"])} />)
        // A compact stack shows two edges at most.
        expect(screen.getAllByRole("button", {name: /^Bring forward/})).toHaveLength(2)
        // Compact: the meta moves to the ··· menu, which is a dropdown on a desktop window.
        expect(screen.queryByText("another session")).toBeNull()
        const more = screen.getByRole("button", {name: "More options"})
        expect(more.getAttribute("aria-haspopup")).toBe("menu")
    })

    it("keeps the wide layout when the stack is wide, on any window", () => {
        phoneWindow(false)
        stackWidth(800)
        render(<DockStack entries={entries(["A", "B", "C", "D"])} />)
        expect(screen.getAllByRole("button", {name: /^Bring forward/})).toHaveLength(3)
        expect(screen.queryByRole("button", {name: "More options"})).toBeNull()
    })

    it("sets the header meta after the name with an 8px gap and no separator", () => {
        phoneWindow(false)
        stackWidth(800)
        render(<DockStack entries={entries(["A"])} />)
        const meta = screen.getByText("another session")
        expect(meta.textContent).toBe("another session")
        expect(meta.parentElement!.className).toContain("gap-2")
        expect(meta.parentElement!.textContent).toBe("Aanother session")
    })

    it("draws the dismiss as a plain ghost button in the foreground color", () => {
        phoneWindow(false)
        stackWidth(800)
        render(<DockStack entries={[dockEntry("A", () => <DismissDock />, {name: "A"})]} />)
        expect(screen.getByRole("button", {name: "Skip"}).className).not.toContain(
            "text-muted-foreground",
        )
    })

    it("shows three cards behind at most, 10px higher and 2.5% narrower a side per place, with a fading line", () => {
        phoneWindow(false)
        stackWidth(800)
        render(<DockStack entries={entries(["A", "B", "C", "D", "E", "F"])} />)
        const cards = screen.getAllByRole("button", {name: /^Bring forward/})
        expect(cards).toHaveLength(3)
        expect(cards.map((card) => card.dataset.top)).toEqual(["-10", "-20", "-30"])
        expect(cards.map((card) => card.style.left)).toEqual(["20px", "40px", "60px"])
        expect(cards[2].style.height).toContain("30px")
        const lines = cards[0].parentElement!.className
        for (const mix of ["_85%", "_60%", "_35%"]) expect(lines).toContain(mix)
    })

    it("puts the dock after the front one nearest, goes around, and says the front dock's place", () => {
        phoneWindow(false)
        stackWidth(800)
        render(<DockStack entries={entries(["A", "B", "C", "D"])} />)
        expect(screen.getByRole("heading", {name: /^A ?, 1 of 4$/})).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: /^Bring forward: C,/}))
        const names = screen
            .getAllByRole("button", {name: /^Bring forward/})
            .map((card) => card.getAttribute("aria-label"))
        expect(names).toEqual([
            "Bring forward: D, Needs approval",
            "Bring forward: A, Needs approval",
            "Bring forward: B, Needs approval",
        ])
        expect(screen.getByRole("heading", {name: /^C ?, 3 of 4$/})).toBeTruthy()
    })

    it("opens the ··· bottom sheet on a phone, with the dock's name, meta, a close and switch rows", () => {
        phoneWindow(true)
        stackWidth(375)
        render(<DockStack entries={entries(["A"])} />)
        fireEvent.click(screen.getByRole("button", {name: "More options"}))
        const sheet = screen.getByTestId("dock-sheet")
        const name = within(sheet).getAllByText("A")
        expect(name.some((el) => el.className.includes("text-title"))).toBe(true)
        expect(within(sheet).getByText("another session")).toBeTruthy()
        expect(within(sheet).getByRole("button", {name: "Close"})).toBeTruthy()
        expect(within(sheet).getByRole("switch", {name: "Always allow"})).toBeTruthy()
    })
})
