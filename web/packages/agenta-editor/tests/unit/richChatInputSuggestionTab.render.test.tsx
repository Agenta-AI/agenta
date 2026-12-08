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
    const pressRight = async () => {
        await act(async () => {
            fireEvent.keyDown(editable, {key: "ArrowRight", code: "ArrowRight", keyCode: 39})
        })
    }
    return {container, editable, onSubmit, onAccept, ref, pressTab, pressRight}
}

describe("the composer offers the suggested reply on Tab or Right arrow", () => {
    it("shows only the suggestion in place of the placeholder, with no key hint", () => {
        const {container, editable} = setup()
        expect(editable.getAttribute("aria-placeholder")).toBe(SUGGESTION)
        expect(container.textContent).toContain(SUGGESTION)
        expect(container.textContent).not.toContain(`${SUGGESTION}Tab`)
    })

    it("types the suggestion into an empty composer without sending it", async () => {
        const {ref, onSubmit, onAccept, pressTab} = setup()
        await pressTab()
        expect(ref.current?.getMarkdown()).toBe(SUGGESTION)
        expect(onAccept).toHaveBeenCalledTimes(1)
        expect(onSubmit).not.toHaveBeenCalled()
    })

    it("types the suggestion in on Right arrow too", async () => {
        const {ref, onSubmit, onAccept, pressRight} = setup()
        await pressRight()
        expect(ref.current?.getMarkdown()).toBe(SUGGESTION)
        expect(onAccept).toHaveBeenCalledTimes(1)
        expect(onSubmit).not.toHaveBeenCalled()
    })

    it("leaves typed text alone", async () => {
        const {ref, onAccept, pressTab, pressRight} = setup()
        await act(async () => {
            await ref.current?.setMarkdown("hello")
        })
        expect(ref.current?.getMarkdown()).toBe("hello")
        await pressTab()
        await pressRight()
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
