// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../../../src/assets/attachmentRules"
import {ChatComposer} from "../../../../src/components/ChatComposer"
import {ComposerRecorder} from "../../../../src/components/composer/ComposerRecorder"
import type {useComposerAttachments} from "../../../../src/hooks/useComposerAttachments"

import {stubWindow} from "./media"

afterEach(cleanup)

const attachments = {
    uploadsEnabled: false,
    files: [],
    rejections: [],
    limits: DEFAULT_ATTACHMENT_LIMITS,
    atMax: false,
    attachmentsSettled: true,
    uploadBlockReason: undefined,
    addFiles: vi.fn(),
    removeFile: vi.fn(),
    dismissRejection: vi.fn(),
    uploads: {retry: vi.fn(), canRetry: vi.fn()},
} as unknown as ReturnType<typeof useComposerAttachments>

/** A speech engine that starts and stops on command. */
class FakeRecognition {
    continuous = false
    interimResults = false
    lang = ""
    onresult = null
    onerror = null
    onend: (() => void) | null = null
    onstart: (() => void) | null = null
    start() {
        this.onstart?.()
    }
    stop() {
        this.onend?.()
    }
    abort() {
        this.onend?.()
    }
}

describe("the recorder", () => {
    it("announces the recording; Esc cancels and Enter keeps the words", () => {
        stubWindow()
        const onCancel = vi.fn()
        const onDone = vi.fn()
        render(
            <ComposerRecorder
                startedAt={Date.now()}
                compact={false}
                keyTips={false}
                onCancel={onCancel}
                onDone={onDone}
            />,
        )
        expect(screen.getByRole("status").textContent).toBe("Recording")
        fireEvent.keyDown(document, {key: "Escape"})
        expect(onCancel).toHaveBeenCalledTimes(1)
        fireEvent.keyDown(document, {key: "Enter"})
        expect(onDone).toHaveBeenCalledTimes(1)
    })

    it("lets Enter on a focused button act as that button", () => {
        stubWindow()
        const onCancel = vi.fn()
        const onDone = vi.fn()
        render(
            <ComposerRecorder
                startedAt={Date.now()}
                compact={false}
                keyTips={false}
                onCancel={onCancel}
                onDone={onDone}
            />,
        )
        const cancel = screen.getByRole("button", {name: /Cancel/})
        cancel.focus()
        fireEvent.keyDown(cancel, {key: "Enter"})
        expect(onDone).not.toHaveBeenCalled()
    })

    it("leaves Esc and Enter to a dialog opened over it", () => {
        stubWindow()
        const onCancel = vi.fn()
        const onDone = vi.fn()
        render(
            <>
                <ComposerRecorder
                    startedAt={Date.now()}
                    compact={false}
                    keyTips={false}
                    onCancel={onCancel}
                    onDone={onDone}
                />
                <div role="dialog" data-state="open" />
            </>,
        )
        fireEvent.keyDown(document, {key: "Escape"})
        fireEvent.keyDown(document, {key: "Enter"})
        expect(onCancel).not.toHaveBeenCalled()
        expect(onDone).not.toHaveBeenCalled()
    })

    it("starts the elapsed time at 0:00", () => {
        stubWindow()
        render(
            <ComposerRecorder
                startedAt={Date.now()}
                compact
                keyTips={false}
                onCancel={vi.fn()}
                onDone={vi.fn()}
            />,
        )
        expect(screen.getByText("0:00")).toBeTruthy()
    })
})

describe("dictation in the composer", () => {
    beforeEach(() => {
        stubWindow()
        ;(window as unknown as {SpeechRecognition: unknown}).SpeechRecognition = FakeRecognition
    })
    afterEach(() => {
        delete (window as unknown as {SpeechRecognition?: unknown}).SpeechRecognition
    })

    it("swaps the bar for the recorder, and Esc brings the bar back", async () => {
        render(<ChatComposer onSubmit={vi.fn()} attachments={attachments} />)
        const mic = await screen.findByRole("button", {name: "Dictate"}, {timeout: 5_000})
        await act(async () => fireEvent.click(mic))
        expect(await screen.findByRole("status")).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Dictate"})).toBeNull()
        await act(async () => fireEvent.keyDown(document, {key: "Escape"}))
        expect(await screen.findByRole("button", {name: "Dictate"})).toBeTruthy()
    })

    it("has no mic when the host turns dictation off", async () => {
        render(
            <ChatComposer
                onSubmit={vi.fn()}
                attachments={attachments}
                features={{dictation: false}}
            />,
        )
        await screen.findByRole("button", {name: "Add files and more"}, {timeout: 5_000})
        expect(screen.queryByRole("button", {name: "Dictate"})).toBeNull()
    })
})

describe("the recorder's level bars", () => {
    it("loop until the mic level arrives, even with an analyser slot", () => {
        stubWindow()
        render(
            <ComposerRecorder
                startedAt={Date.now()}
                analyserRef={{current: null}}
                compact={false}
                keyTips={false}
                onCancel={vi.fn()}
                onDone={vi.fn()}
            />,
        )
        const bars = document.querySelectorAll("i.ag-level")
        expect(bars).toHaveLength(28)
    })
})
