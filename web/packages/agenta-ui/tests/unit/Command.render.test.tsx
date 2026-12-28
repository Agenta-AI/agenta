// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {Command, CommandItem, CommandList} from "../../src/primitives/command"

// jsdom has no ResizeObserver; cmdk sizes its list with one.
class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver
// cmdk's list scrolls the selected row into view.
Element.prototype.scrollIntoView ??= () => {}

afterEach(cleanup)

describe("Command", () => {
    it("leaves Enter on a button in the list to that button", () => {
        const onSelect = vi.fn()
        render(
            <Command>
                <CommandList>
                    <button type="button">Retry</button>
                    <CommandItem value="create" onSelect={onSelect}>
                        Create new secret
                    </CommandItem>
                </CommandList>
            </Command>,
        )
        // False when a handler prevented the key, and the button then gets no click.
        expect(fireEvent.keyDown(screen.getByText("Retry"), {key: "Enter"})).toBe(true)
        expect(onSelect).not.toHaveBeenCalled()
    })
})
