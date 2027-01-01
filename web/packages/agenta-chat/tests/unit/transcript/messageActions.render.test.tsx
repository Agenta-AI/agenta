// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {MessageActions} from "../../../src/transcript/MessageActions"
import {stubWindow} from "../components/composer/media"

const onRewind = vi.fn()
const onLink = vi.fn()
const show = () =>
    render(
        <Provider store={createStore()}>
            <MessageActions meta={{messageId: "m1", copyText: "hello", onRewind}}>
                <a href="#doc" onClick={onLink}>
                    hello
                </a>
            </MessageActions>
        </Provider>,
    )
const bubble = () => screen.getByText("hello")
const down = (at = {clientX: 10, clientY: 10}) =>
    fireEvent(
        bubble(),
        Object.assign(new MouseEvent("pointerdown", {bubbles: true, ...at}), {isPrimary: true}),
    )
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
const sheet = () => screen.queryByRole("menu")

beforeEach(() => {
    vi.useFakeTimers()
    stubWindow({touch: true, compact: true})
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.clearAllMocks()
})

describe("a hold on a message", () => {
    it("opens its actions, and the click of the lifted finger does not follow a link", async () => {
        show()
        down()
        await pass(500)
        expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual([
            "Copy",
            "Edit message",
        ])
        fireEvent.click(bubble())
        expect(onLink).not.toHaveBeenCalled()
    })

    it("leaves a tap and a scroll alone", async () => {
        show()
        down()
        fireEvent.pointerUp(bubble())
        await pass(500)
        fireEvent.click(bubble())
        expect(sheet()).toBeNull()
        expect(onLink).toHaveBeenCalledOnce()

        down()
        fireEvent(
            bubble(),
            new MouseEvent("pointermove", {bubbles: true, clientX: 10, clientY: 40}),
        )
        await pass(500)
        expect(sheet()).toBeNull()
    })

    it("runs Edit from the first tap in the sheet", async () => {
        show()
        down()
        await pass(500)
        fireEvent.click(screen.getByRole("menuitem", {name: "Edit message"}))
        expect(onRewind).toHaveBeenCalledOnce()
    })

    it("has a button for a screen reader and a keyboard", async () => {
        show()
        fireEvent.click(screen.getByRole("button", {name: "Message actions"}))
        await pass(0)
        expect(sheet()).not.toBeNull()
    })
})
