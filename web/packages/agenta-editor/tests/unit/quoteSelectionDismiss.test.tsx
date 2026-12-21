// @vitest-environment jsdom
import {act, fireEvent, renderHook} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useQuoteSelection} from "../../src/quote-selection/useQuoteSelection"

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))

const select = async (node: Node, from: number, to: number) => {
    window.getSelection()!.setBaseAndExtent(node, from, node, to)
    fireEvent(document, new Event("selectionchange"))
    await frame()
}

beforeEach(() => {
    Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20)
    document.body.innerHTML =
        '<div id="root"><p data-quotable data-quote-kind="message" data-quote-message-id="m1">One two three</p></div>'
})
afterEach(() => {
    window.getSelection()!.removeAllRanges()
    vi.restoreAllMocks()
})

describe("a selection whose quote bar was closed", () => {
    it.each(["Escape", "Shift", "Tab", "ArrowDown"])(
        "stays closed when %s is released",
        async (key) => {
            const root = document.getElementById("root")!
            const words = root.querySelector("p")!.firstChild!
            const {result} = renderHook(() =>
                useQuoteSelection({rootRef: {current: root}, enabled: true, onReply: vi.fn()}),
            )
            await select(words, 0, 3)
            expect(result.current.candidate?.text).toBe("One")

            act(() => result.current.dismiss())
            fireEvent.keyUp(document, {key})
            await frame()
            expect(result.current.candidate).toBeNull()

            await select(words, 4, 7)
            expect(result.current.candidate?.text).toBe("two")
        },
    )

    it("gives the same words up on the next press, so a new drag can select them", async () => {
        const root = document.getElementById("root")!
        const words = root.querySelector("p")!.firstChild!
        const {result} = renderHook(() =>
            useQuoteSelection({rootRef: {current: root}, enabled: true, onReply: vi.fn()}),
        )
        await select(words, 0, 3)
        act(() => result.current.dismiss())

        fireEvent(root, new MouseEvent("pointerdown", {bubbles: true, button: 0}))
        expect(window.getSelection()!.isCollapsed).toBe(true)
        fireEvent(root, new MouseEvent("pointerup", {bubbles: true, button: 0}))
        await select(words, 0, 3)
        expect(result.current.candidate?.text).toBe("One")
    })
})
