// @vitest-environment jsdom
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {EntityMentionCard} from "@/features/chat/entity-mentions/EntityMentionCard"
import type {EntityMentionDetails} from "@/features/chat/entity-mentions/entityMentionKinds"

afterEach(cleanup)

const card = (details: EntityMentionDetails) => (
    <EntityMentionCard
        kind="agent"
        mark={null}
        fallbackName="Thought Partner"
        details={details}
        onOpen={vi.fn()}
    />
)

describe("msg-chip-error: trying the details again", () => {
    it("keeps the focused button while a first read starts over, then shows the details", () => {
        const {rerender} = render(card({state: "error", retrying: false, onRetry: vi.fn()}))
        const button = screen.getByRole("button", {name: "Try again"})
        button.focus()

        rerender(card({state: "loading"}))
        expect(document.activeElement).toBe(button)
        expect(button.getAttribute("aria-busy")).toBe("true")

        rerender(card({state: "ready", name: "Thought Partner", description: "Sorts ideas"}))
        expect(screen.getByText("Sorts ideas")).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Try again"})).toBeNull()
    })
})
