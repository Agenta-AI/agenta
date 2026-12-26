// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {Kbd} from "../../src/primitives/kbd"
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "../../src/primitives/tooltip"
import {ShortcutKeys} from "../../src/shell/shortcuts/ShortcutKeys"

// jsdom has no ResizeObserver; Radix measures the arrow with one.
class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

afterEach(cleanup)

describe("Tooltip shortcut", () => {
    it("prints the keys as plain text after the label", () => {
        render(
            <TooltipProvider>
                <Tooltip open>
                    <TooltipTrigger asChild>
                        <button type="button">go</button>
                    </TooltipTrigger>
                    <TooltipContent shortcut={["⌥", "O"]}>Files</TooltipContent>
                </Tooltip>
            </TooltipProvider>,
        )
        const content = document.querySelector('[data-slot="tooltip-content"]')
        expect(content).not.toBeNull()
        expect(content!.className).toContain("text-meta")
        expect(content!.className).not.toContain("text-field-md")
        expect(content!.querySelector('[data-slot="tooltip-shortcut"]')?.textContent).toBe("⌥O")
        expect(content!.querySelector('[data-slot="kbd"]')).toBeNull()
    })

    it("prints nothing for an empty chord", () => {
        render(
            <TooltipProvider>
                <Tooltip open>
                    <TooltipTrigger asChild>
                        <button type="button">go</button>
                    </TooltipTrigger>
                    <TooltipContent shortcut={[]}>Close</TooltipContent>
                </Tooltip>
            </TooltipProvider>,
        )
        expect(document.querySelector('[data-slot="tooltip-shortcut"]')).toBeNull()
    })

    it("Escape closes it and still reaches what is under it", () => {
        const escaped = vi.fn()
        render(
            <div onKeyDown={(event) => escaped(event.defaultPrevented)}>
                <TooltipProvider>
                    <Tooltip defaultOpen>
                        <TooltipTrigger asChild>
                            <button type="button">go</button>
                        </TooltipTrigger>
                        <TooltipContent>Close</TooltipContent>
                    </Tooltip>
                </TooltipProvider>
            </div>,
        )
        const shown = () => document.querySelector('[data-slot="tooltip-content"]')
        expect(shown()).not.toBeNull()
        fireEvent.keyDown(screen.getByText("go"), {key: "Escape"})
        expect(shown()).toBeNull()
        expect(escaped).toHaveBeenCalledExactlyOnceWith(false)
    })

    it("ShortcutKeys prints Kbd caps", () => {
        render(<ShortcutKeys chord={{modifiers: ["mod"], key: "k"}} tone="inverse" size="md" />)
        const caps = document.querySelectorAll('[data-slot="kbd"]')
        expect(caps.length).toBe(2)
        expect(caps[0].className).toContain("bg-background/20")
        expect(caps[0].className).toContain("h-5")
    })

    it("Kbd flips to the inverse tone only under tooltip content", () => {
        render(<Kbd>K</Kbd>)
        expect(screen.getByText("K").className).toContain(
            "[[data-slot=tooltip-content]_&]:bg-background/20",
        )
    })
})
