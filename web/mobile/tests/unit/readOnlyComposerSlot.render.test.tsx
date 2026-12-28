// @vitest-environment jsdom
/** The read-only notice's own states: two tones, Try again when access could not load, and a
 * draft that lost its send offered back. */
import {composerDraftBySession} from "@agenta/chat/state"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ReadOnlyComposerSlot} from "../../src/features/chat/ReadOnlyComposerSlot"
import type {SessionReadOnly} from "../../src/features/chat/sessionReadOnly"

const copied = vi.hoisted(() => ({text: ""}))
vi.mock("@agenta/ui/utils", async (orig) => ({
    ...(await orig<object>()),
    copyToClipboard: async (text: string) => {
        copied.text = text
        return true
    },
}))

afterEach(() => {
    cleanup()
    composerDraftBySession.clear()
})

const viewer: SessionReadOnly = {
    reason: "viewer",
    text: "You can view this chat, but you cannot send to it.",
    ask: "Ask Alice for “Can send” access.",
    notice: "",
    approvalNote: null,
}

describe("the read-only notice", () => {
    it("says why in muted and what to do in foreground, with no action", () => {
        render(<ReadOnlyComposerSlot readOnly={viewer} sessionId="s1" />)
        const ask = screen.getByText("Ask Alice for “Can send” access.")
        expect(ask.className).toContain("text-foreground")
        expect(screen.getByTestId("read-only-composer").textContent).toBe(
            "You can view this chat, but you cannot send to it. Ask Alice for “Can send” access.",
        )
        expect(screen.queryByRole("button")).toBeNull()
    })

    it("offers Try again when access could not load", () => {
        const onRetry = vi.fn()
        render(
            <ReadOnlyComposerSlot
                readOnly={{...viewer, reason: "access_unknown", text: "Couldn't load.", ask: null}}
                sessionId="s1"
                onRetry={onRetry}
            />,
        )
        fireEvent.click(screen.getByRole("button", {name: "Try again"}))
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it("keeps Try again over a draft when access only failed to load", async () => {
        composerDraftBySession.set("s1", "half a thought")
        render(
            <ReadOnlyComposerSlot
                readOnly={{...viewer, reason: "access_unknown", text: "Couldn't load.", ask: null}}
                sessionId="s1"
                onRetry={vi.fn()}
            />,
        )
        await act(async () => {})
        expect(screen.getByRole("button", {name: "Try again"})).toBeTruthy()
        expect(
            screen.queryByText("You can no longer send messages here. Your draft is kept below."),
        ).toBeNull()
    })

    it("says a draft was not sent when access drops while it waits, and copies it", async () => {
        composerDraftBySession.set("s1", "half a thought")
        render(<ReadOnlyComposerSlot readOnly={viewer} sessionId="s1" />)
        expect(
            await screen.findByText(
                "You can no longer send messages here. Your draft is kept below.",
            ),
        ).toBeTruthy()
        expect(screen.getByText("half a thought")).toBeTruthy()
        await act(async () => fireEvent.click(screen.getByRole("button", {name: "Copy draft"})))
        expect(copied.text).toBe("half a thought")
    })
})
