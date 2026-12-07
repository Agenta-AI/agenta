/** @vitest-environment jsdom */
import {createRef} from "react"

import {act, cleanup, fireEvent, render} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {RichChatInput, type RichChatInputHandle} from "../../src/rich-chat-input"

afterEach(cleanup)

const SUGGESTION = "Care tips for the snake plant"

const setup = () => {
    const onSubmit = vi.fn()
    const onAccept = vi.fn()
    const ref = createRef<RichChatInputHandle>()
    const {container} = render(
        <RichChatInput
            ref={ref}
            onSubmit={onSubmit}
            suggestion={SUGGESTION}
            onAcceptSuggestion={onAccept}
        />,
    )
    const editable = container.querySelector("[contenteditable='true']") as HTMLElement
    expect(editable).toBeTruthy()
    const pressTab = async (init: {shiftKey?: boolean} = {}) => {
        await act(async () => {
            fireEvent.keyDown(editable, {key: "Tab", code: "Tab", keyCode: 9, ...init})
        })
    }
    return {container, editable, onSubmit, onAccept, ref, pressTab}
}

describe("the composer offers the suggested reply on Tab", () => {
    it("shows the suggestion and a plain Tab word in place of the placeholder", () => {
        const {container, editable} = setup()
        expect(editable.getAttribute("aria-placeholder")).toBe(SUGGESTION)
        expect(container.textContent).toContain(`${SUGGESTION}Tab`)
        // A quiet word, not a key cap.
        const tabCap = Array.from(container.querySelectorAll("kbd")).find(
            (node) => node.textContent === "Tab",
        )
        expect(tabCap).toBeUndefined()
    })

    it("types the suggestion into an empty composer without sending it", async () => {
        const {ref, onSubmit, onAccept, pressTab} = setup()
        await pressTab()
        expect(ref.current?.getMarkdown()).toBe(SUGGESTION)
        expect(onAccept).toHaveBeenCalledTimes(1)
        expect(onSubmit).not.toHaveBeenCalled()
    })

    it("leaves typed text alone", async () => {
        const {ref, onAccept, pressTab} = setup()
        await act(async () => {
            await ref.current?.setMarkdown("hello")
        })
        expect(ref.current?.getMarkdown()).toBe("hello")
        await pressTab()
        expect(ref.current?.getMarkdown()).not.toContain(SUGGESTION)
        expect(onAccept).not.toHaveBeenCalled()
    })

    it("ignores Shift+Tab", async () => {
        const {ref, onAccept, pressTab} = setup()
        await pressTab({shiftKey: true})
        expect(ref.current?.getMarkdown()).toBe("")
        expect(onAccept).not.toHaveBeenCalled()
    })
})
