/**
 * @vitest-environment jsdom
 */
import {clearQuotes, restoreQuotes} from "@agenta/editor/quote-selection"
import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../src/assets/attachmentRules"
import {ChatComposer} from "../../src/components/ChatComposer"
import {ComposerRecorder} from "../../src/components/composer/ComposerRecorder"
import type {useComposerAttachments} from "../../src/hooks/useComposerAttachments"

// The quote layer's end of the composer's registration.
const note = vi.hoisted(() => ({sendNow: (): boolean => false}))
vi.mock("@agenta/editor/quote-selection", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/editor/quote-selection")>()),
    registerQuoteSubmit: (_sessionId: string, submit: () => boolean) => {
        note.sendNow = submit
        return () => undefined
    },
}))

afterEach(() => {
    cleanup()
    clearQuotes("s1")
})

const attachments = {
    sessionId: "s1",
    uploadsEnabled: false,
    files: [],
    rejections: [],
    limits: DEFAULT_ATTACHMENT_LIMITS,
    atMax: false,
    attachmentsSettled: true,
    addFiles: vi.fn(),
    removeFile: vi.fn(),
    dismissRejection: vi.fn(),
    uploads: {retry: vi.fn(), canRetry: vi.fn()},
} as unknown as ReturnType<typeof useComposerAttachments>

it("q-note: Send now sends a quote staged in the same event over an empty composer", async () => {
    const onSubmit = vi.fn()
    render(<ChatComposer onSubmit={onSubmit} attachments={attachments} />)
    await screen.findByRole("textbox", {}, {timeout: 5_000})
    act(() => {
        restoreQuotes("s1", [
            {
                id: "q1",
                text: "Q3 revenue grew 40%",
                note: "why?",
                staged: true,
                stale: false,
                source: {kind: "message", messageId: "m1"},
            },
        ])
        note.sendNow()
    })
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit.mock.calls[0][0]).toContain("why?")
})

it("q-note-dictate: Escape drops the words and leaves the sheet that holds the recorder", () => {
    const onCancel = vi.fn()
    const sheetSaw = vi.fn((event: KeyboardEvent) => event.defaultPrevented)
    document.addEventListener("keydown", sheetSaw, true)
    render(
        <div role="dialog" data-state="open">
            <ComposerRecorder
                startedAt={0}
                compact
                keyTips={false}
                onCancel={onCancel}
                onDone={vi.fn()}
            />
        </div>,
    )
    document.body.dispatchEvent(
        new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}),
    )
    document.removeEventListener("keydown", sheetSaw, true)
    expect(onCancel).toHaveBeenCalledOnce()
    expect(sheetSaw).toHaveReturnedWith(true)
})
