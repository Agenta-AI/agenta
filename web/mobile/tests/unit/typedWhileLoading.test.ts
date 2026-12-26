/** What is typed before the Builder's chat is known goes to that chat's draft. */
import {composerDraftBySession} from "@agenta/chat/state"
import {beforeEach, expect, it} from "vitest"

import {giveTypedDraft, keepTypedDraft, typedDraft} from "@/features/builder/typedWhileLoading"

beforeEach(() => composerDraftBySession.clear())

it("gives the typed text to the chat once", () => {
    keepTypedDraft("Make replies shorter")
    giveTypedDraft("chat-1")
    expect(typedDraft("chat-1")).toBe("Make replies shorter")
    expect(typedDraft()).toBeUndefined()
    giveTypedDraft("chat-2")
    expect(typedDraft("chat-2")).toBeUndefined()
})

it("keeps the draft that the chat has already", () => {
    keepTypedDraft("Old words", "chat-1")
    keepTypedDraft("New words")
    giveTypedDraft("chat-1")
    expect(typedDraft("chat-1")).toBe("Old words\n\nNew words")
})

it("forgets a text that was cleared", () => {
    keepTypedDraft("Hi")
    keepTypedDraft(" ")
    expect(typedDraft()).toBeUndefined()
})
