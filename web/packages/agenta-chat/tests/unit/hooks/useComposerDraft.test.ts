// @vitest-environment jsdom
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {renderHook} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {useComposerDraft} from "../../../src/hooks/useComposerDraft"
import {composerDraftBySession} from "../../../src/state/sessionEphemera"

// The editor is gone first when a chat closes, so its handle answers nothing.
const gone: {current: RichChatInputHandle | null} = {current: null}
const setup = () => renderHook(() => useComposerDraft({sessionId: "session-1", richInputRef: gone}))

afterEach(() => composerDraftBySession.delete("session-1"))

describe("a draft when the chat closes", () => {
    it("is kept although it was typed just before", () => {
        const {result, unmount} = setup()
        result.current.handleComposerChange("half a thought")
        unmount()
        expect(composerDraftBySession.get("session-1")).toBe("half a thought")
    })

    it("does not come back for a message that was sent", () => {
        const {result, unmount} = setup()
        result.current.handleComposerChange("sent")
        result.current.clearDraft()
        unmount()
        expect(composerDraftBySession.get("session-1")).toBeUndefined()
    })

    it("stays as it was when nothing was typed", () => {
        composerDraftBySession.set("session-1", "from before")
        setup().unmount()
        expect(composerDraftBySession.get("session-1")).toBe("from before")
    })
})
