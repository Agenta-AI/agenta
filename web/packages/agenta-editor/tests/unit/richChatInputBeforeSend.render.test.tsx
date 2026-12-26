/** @vitest-environment jsdom */
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {RichChatInput} from "../../src/rich-chat-input"

afterEach(cleanup)

describe("composer slot before Send", () => {
    it("renders the slot directly before the Send button, after the prefix", () => {
        render(
            <RichChatInput
                onSubmit={vi.fn()}
                prefix={<button type="button">Attach</button>}
                beforeSend={<button type="button">Model</button>}
                trailing={<button type="button">After</button>}
            />,
        )
        const model = screen.getByRole("button", {name: "Model"})
        const send = screen.getByRole("button", {name: "Send"})
        // Send may sit in its tooltip trigger: compare the right group's direct children.
        const row = Array.from(model.parentElement!.children)
        const sendSlot = row.findIndex((child) => child.contains(send))
        expect(sendSlot).toBeGreaterThan(-1)
        expect(row.indexOf(model)).toBe(sendSlot - 1)
        expect(row.indexOf(screen.getByRole("button", {name: "After"}))).toBeGreaterThan(sendSlot)
        // The prefix stays in its own group on the left.
        expect(screen.getByRole("button", {name: "Attach"}).parentElement).not.toBe(
            model.parentElement,
        )
    })
})
