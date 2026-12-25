// @vitest-environment jsdom
/** The comment box after a rating: a failed send keeps the draft, and the row stays shown. */
import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

const state = vi.hoisted(() => ({
    rate: vi.fn(),
    comment: vi.fn(),
    reload: vi.fn(),
}))

vi.mock("../../../src/state/chatFeedback", async () => {
    const {atom} = await import("jotai")
    const turnState = atom({
        feedback: {rating: "bad", comment: ""},
        ready: true,
        loadFailed: false,
        saving: false,
    })
    return {
        turnChatFeedbackAtom: () => turnState,
        rateTurnAtom: atom(null, (_get, _set, args) => state.rate(args)),
        commentTurnAtom: atom(null, (_get, _set, args) => state.comment(args)),
        refetchSessionChatFeedbackAtom: atom(null, (_get, _set, id) => state.reload(id)),
    }
})

import {TurnFeedback} from "../../../src/components/TurnFeedback"

afterEach(() => {
    cleanup()
    vi.clearAllMocks()
})

const openCommentBox = async () => {
    state.rate.mockResolvedValue(true)
    const view = render(<TurnFeedback sessionId="session-1" turnId="turn-1" />)
    fireEvent.click(screen.getAllByRole("button")[0])
    const box = await screen.findByRole("textbox")
    fireEvent.change(box, {target: {value: "I asked for one tool."}})
    return view
}

const send = () => fireEvent.click(screen.getByRole("button", {name: /send/i}))

describe("TurnFeedback comment box", () => {
    it("reopens the box with the draft after a failed save", async () => {
        state.comment.mockResolvedValue(false)
        await openCommentBox()
        send()
        await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())
        expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
            "I asked for one tool.",
        )
        expect(state.comment).toHaveBeenCalledWith({
            sessionId: "session-1",
            turnId: "turn-1",
            comment: "I asked for one tool.",
        })
    })

    it("closes the box after a saved comment", async () => {
        state.comment.mockResolvedValue(true)
        await openCommentBox()
        send()
        await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull())
        expect(screen.queryByRole("alert")).toBeNull()
    })

    it("keeps the action row shown while the box is open", async () => {
        const {container} = await openCommentBox()
        expect(container.querySelector("[data-turn-toolbar-hold]")).not.toBeNull()
        fireEvent.click(screen.getByRole("button", {name: /skip/i}))
        await waitFor(() => expect(container.querySelector("[data-turn-toolbar-hold]")).toBeNull())
    })
})
