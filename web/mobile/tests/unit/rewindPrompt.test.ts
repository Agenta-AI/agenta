import {describe, expect, it} from "vitest"

import {rewindPrompt} from "@/features/chat/rewindPrompt"

describe("rewindPrompt: what Run again and Edit message ask first", () => {
    it("rt-last: the last reply runs again at once", () => {
        expect(rewindPrompt({isUser: false, removed: 0, tools: []})).toBeNull()
    })

    it("rt-older-confirm: an older reply always asks, and says how many messages go", () => {
        expect(rewindPrompt({isUser: false, removed: 2, tools: []})).toEqual({
            title: "Run again from this reply?",
            body: "The 2 messages after it are removed.",
        })
    })

    it("rt-side: it also says what running again does not undo", () => {
        expect(
            rewindPrompt({isUser: false, removed: 2, tools: ["Send a message in Slack"]}),
        ).toEqual({
            title: "Run again from this reply?",
            body: "The 2 messages after it are removed. Running again does not undo what the agent already did: Send a message in Slack.",
        })
    })

    it("msg-rewind: editing your message asks only when a tool already did something", () => {
        expect(rewindPrompt({isUser: true, removed: 3, tools: []})).toBeNull()
        expect(rewindPrompt({isUser: true, removed: 3, tools: ["A", "B"]})?.title).toBe(
            "Run again from this message?",
        )
    })
})
