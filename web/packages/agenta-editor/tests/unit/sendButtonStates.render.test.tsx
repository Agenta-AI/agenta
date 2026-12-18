/** @vitest-environment jsdom */
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {RichChatInput} from "../../src/rich-chat-input"

afterEach(cleanup)

/** Hover the button's tooltip trigger and return the tooltip text. */
const tipOf = async (name: string) => {
    const button = screen.getByRole("button", {name})
    await act(async () => {
        fireEvent.pointerMove(button.parentElement!)
        fireEvent.focus(button.parentElement!)
        fireEvent.focus(button)
    })
    return (await screen.findByRole("tooltip")).textContent
}

describe("the Send and Stop states, as the design board draws them", () => {
    it("running: Stop has a 14px foreground square and the tooltip Stop", async () => {
        render(<RichChatInput onSubmit={vi.fn()} streaming onStop={vi.fn()} />)
        const stop = screen.getByRole("button", {name: "Stop"})
        expect(stop.querySelector("svg")?.getAttribute("class")).toContain("size-3.5")
        expect(stop.querySelector("svg")?.getAttribute("class")).toContain("text-foreground")
        expect(await tipOf("Stop")).toBe("Stop")
    })

    it("stopping: a spinner in place of the square and the tooltip Stopping", async () => {
        render(<RichChatInput onSubmit={vi.fn()} streaming stopping onStop={vi.fn()} />)
        const stop = screen.getByRole("button", {name: "Stopping"})
        expect(stop.querySelector("svg")?.getAttribute("class")).toContain("animate-spin")
        expect(await tipOf("Stopping")).toBe("Stopping")
    })

    it("running with a draft: Send queues, and its tooltip says so", async () => {
        render(<RichChatInput onSubmit={vi.fn()} streaming onStop={vi.fn()} sendForceEnabled />)
        expect(screen.queryByRole("button", {name: "Stop"})).toBeNull()
        expect(await tipOf("Send")).toBe("Queue↵Sends when the agent is done")
    })

    it("sending: a 14px spinner and the tooltip Sending", async () => {
        render(<RichChatInput onSubmit={vi.fn()} sending sendForceEnabled />)
        const send = screen.getByRole("button", {name: "Sending"})
        expect(send.querySelector("svg")?.getAttribute("class")).toContain("size-3.5")
        expect(await tipOf("Sending")).toBe("Sending")
    })
})
