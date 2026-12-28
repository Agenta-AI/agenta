// @vitest-environment jsdom
// Several steps wait: the widget shows one, the step the open choice names, and comes back.
import {createRef} from "react"

import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

const chat = vi.hoisted(() => ({current: {} as Record<string, unknown>}))
vi.mock("@/features/embed/useEmbedConversation", () => ({useEmbedConversation: () => chat.current}))
vi.mock("@/features/embed/EmbedTranscript", () => ({EmbedTranscript: () => null}))
vi.mock("@/features/embed/EmbedComposer", () => ({EmbedComposer: () => null}))
vi.mock("@/features/embed/EmbedHeader", () => ({EmbedHeader: () => null}))

import {EmbedChat} from "@/features/embed/EmbedChat"

const step = (approvalId: string, text: string) => ({
    approvalId,
    toolName: "send_note",
    input: {text},
})
const pending = [step("a", "First note"), step("b", "Second note")]

const view = () => (
    <EmbedChat
        embedId="e"
        appearance={{name: "Agent"} as never}
        visitorKey="k"
        host={createRef() as never}
    />
)

afterEach(cleanup)

describe("the widget's approval", () => {
    it("draws one step with no row buttons, and answers that step", async () => {
        const answerApproval = vi.fn(async () => undefined)
        chat.current = {
            conversations: [],
            messages: [{id: "m"}],
            pendingApprovals: pending,
            openApproval: pending[1],
            approvalRound: 0,
            answerApproval,
        }
        const {rerender} = render(view())
        expect(screen.getByText("Second note")).toBeTruthy()
        expect(screen.queryByText("First note")).toBeNull()
        expect(screen.queryByTestId("approval-steps")).toBeNull()

        await act(async () => screen.getByRole("button", {name: "Approve"}).click())
        expect(answerApproval).toHaveBeenCalledExactlyOnceWith("b", true)
        const slot = () => screen.getByTestId("approval-message").closest("[inert]")
        expect(slot()).not.toBeNull()

        // The server dropped the answer: the hook opens a new round.
        chat.current = {...chat.current, approvalRound: 1}
        rerender(view())
        expect(slot()).toBeNull()
    })
})
