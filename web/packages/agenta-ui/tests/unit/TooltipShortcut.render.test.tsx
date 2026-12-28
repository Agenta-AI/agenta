// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "../../src/primitives/tooltip"

// jsdom has no ResizeObserver; Radix measures the arrow with one.
class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

afterEach(cleanup)

describe("Tooltip shortcut", () => {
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
})
