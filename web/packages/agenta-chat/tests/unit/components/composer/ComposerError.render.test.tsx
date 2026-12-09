// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../../../src/assets/attachmentRules"
import {ChatComposer} from "../../../../src/components/ChatComposer"
import {ComposerError} from "../../../../src/components/composer/ComposerError"
import type {useComposerAttachments} from "../../../../src/hooks/useComposerAttachments"

import {stubWindow} from "./media"

afterEach(cleanup)

describe("the composer's error banner", () => {
    it("announces the message and retries the send", () => {
        const onRetry = vi.fn()
        const onDismiss = vi.fn()
        render(
            <ComposerError message="Message wasn't sent" onRetry={onRetry} onDismiss={onDismiss} />,
        )
        expect(screen.getByRole("alert").textContent).toContain("Message wasn't sent")
        fireEvent.click(screen.getByRole("button", {name: "Try again"}))
        expect(onRetry).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByRole("button", {name: "Dismiss"}))
        expect(onDismiss).toHaveBeenCalledTimes(1)
    })

    it("offers no retry where there is nothing to send again", () => {
        render(<ComposerError message="Microphone blocked" onDismiss={vi.fn()} />)
        expect(screen.queryByRole("button", {name: "Try again"})).toBeNull()
    })
})

const withRejection = (rejections: {name: string; reason: string}[]) =>
    ({
        uploadsEnabled: true,
        files: [],
        rejections,
        limits: DEFAULT_ATTACHMENT_LIMITS,
        atMax: false,
        attachmentsSettled: true,
        uploadBlockReason: undefined,
        addFiles: vi.fn(),
        removeFile: vi.fn(),
        dismissRejection: vi.fn(),
        uploads: {retry: vi.fn(), canRetry: vi.fn()},
    }) as unknown as ReturnType<typeof useComposerAttachments>

describe("a failed attachment", () => {
    it("marks the shell, holds Send and Enter, and says why; removing it clears all three", async () => {
        stubWindow()
        const onSubmit = vi.fn()
        const failed = withRejection([
            {name: "app.dmg", reason: "This file is too large to upload."},
        ])
        const view = render(<ChatComposer onSubmit={onSubmit} attachments={failed} />)
        const field = await screen.findByRole("textbox", {}, {timeout: 5_000})
        const shell = () => view.container.querySelector(".ag-composer-shell")
        const send = () => screen.getByRole("button", {name: "Send"}) as HTMLButtonElement

        expect(shell()?.getAttribute("data-error")).toBe("true")
        expect(send().disabled).toBe(true)
        await act(async () => fireEvent.focus(send().parentElement as HTMLElement))
        await act(async () => {
            field.focus()
            document.execCommand?.("insertText", false, "hello")
            field.dispatchEvent(
                new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}),
            )
        })
        expect(onSubmit).not.toHaveBeenCalled()
        expect(await screen.findAllByText("Remove the file that failed to send")).not.toHaveLength(
            0,
        )

        view.rerender(<ChatComposer onSubmit={onSubmit} attachments={withRejection([])} />)
        expect(shell()?.getAttribute("data-error")).toBeNull()
        expect(screen.queryByText("Remove the file that failed to send")).toBeNull()
    })
})
