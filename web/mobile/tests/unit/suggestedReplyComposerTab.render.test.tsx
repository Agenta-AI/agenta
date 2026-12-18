// @vitest-environment jsdom
import type {RenderItem} from "@agenta/chat/model"
import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ChangeResultHostContext} from "@/features/chat/changeResultHost"
import {SuggestedReplyHostContext, useSuggestedReplyHost} from "@/features/chat/suggestedReplyHost"
import {TurnSuggestedReplies} from "@/features/chat/TurnSuggestedReplies"

afterEach(cleanup)

const items: RenderItem[] = [
    {kind: "part", index: 0, part: {type: "text", text: "Which plant?"} as never},
    {
        kind: "tools",
        index: 1,
        parts: [
            {
                type: "tool-suggest_replies",
                toolCallId: "s1",
                state: "output-available",
                input: {},
                output: {replies: ["Snake plant", "Peace lily"]},
            } as never,
        ],
    },
]

let composerReply: ReturnType<typeof useSuggestedReplyHost>["composerSuggestedReply"] = null

/** The conversation's wiring, minus everything else: the hook, the card, the composer's side. */
const Conversation = ({send}: {send: (text: string) => void}) => {
    const {host, composerSuggestedReply} = useSuggestedReplyHost()
    composerReply = composerSuggestedReply
    return (
        <ChangeResultHostContext.Provider value={{readOnly: false, send}}>
            <SuggestedReplyHostContext.Provider value={host}>
                <TurnSuggestedReplies items={items} finished latest failed={false} />
            </SuggestedReplyHostContext.Provider>
        </ChangeResultHostContext.Provider>
    )
}

describe("the replies card and the composer share one state", () => {
    it("offers the first reply to the composer while the card is open", () => {
        render(<Conversation send={vi.fn()} />)
        expect(screen.getByText("Snake plant")).toBeTruthy()
        expect(composerReply?.text).toBe("Snake plant")
    })

    it("closes the card when the composer takes the reply with Tab", async () => {
        const send = vi.fn()
        render(<Conversation send={send} />)
        await act(async () => composerReply?.onAccept())
        expect(composerReply).toBeNull()
        await waitFor(() => expect(screen.queryByText("Snake plant")).toBeNull())
        expect(send).not.toHaveBeenCalled()
    })

    it("sends nothing from a tap on the fading card after Tab", async () => {
        const send = vi.fn()
        render(<Conversation send={send} />)
        const reply = screen.getByText("Peace lily")
        await act(async () => composerReply?.onAccept())
        // The card fades out after the close: a tap on it in that time must not send.
        await act(async () => {
            fireEvent.click(reply)
        })
        expect(send).not.toHaveBeenCalled()
    })

    it("takes the composer's reply back when the card is dismissed", async () => {
        const send = vi.fn()
        render(<Conversation send={send} />)
        await act(async () => {
            fireEvent.click(screen.getByLabelText("Dismiss suggested replies"))
        })
        expect(composerReply).toBeNull()
        expect(send).not.toHaveBeenCalled()
    })

    it("takes the composer's reply back when a reply is tapped", async () => {
        const send = vi.fn()
        render(<Conversation send={send} />)
        await act(async () => {
            fireEvent.click(screen.getByText("Peace lily"))
        })
        expect(send).toHaveBeenCalledExactlyOnceWith("Peace lily")
        expect(composerReply).toBeNull()
    })
})
