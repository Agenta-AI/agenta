// @vitest-environment jsdom
import {createRef} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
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
        const alert = screen.getByRole("alert")
        expect(alert.textContent).toContain("Message wasn't sent")
        // The board's inset banner: a 10% destructive fill, no border of its own.
        expect(alert.getAttribute("data-slot")).toBe("alert")
        expect(alert.className).toMatch(/\bbg-destructive\/10\b/)
        expect(alert.className).not.toMatch(/\bborder-b\b/)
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
        const inputRef = createRef<RichChatInputHandle>()
        const view = render(
            <ChatComposer onSubmit={onSubmit} attachments={failed} inputRef={inputRef} />,
        )
        const field = await screen.findByRole("textbox", {}, {timeout: 5_000})
        const shell = () => view.container.querySelector(".ag-composer-shell")
        const send = () => screen.getByRole("button", {name: "Send"}) as HTMLButtonElement

        // A real draft, so only the failed file can be what holds the send.
        await act(async () => {
            inputRef.current?.focus()
            inputRef.current?.insertText("hello")
        })
        expect(inputRef.current?.getMarkdown().trim()).toBe("hello")
        // One red signal: the shell and the card keep their neutral edge.
        expect(shell()?.hasAttribute("data-error")).toBe(false)
        expect(view.container.querySelector(".group\\/card")?.className).toContain("border-border")
        expect(view.container.querySelector(".group\\/card")?.className).not.toContain(
            "border-destructive",
        )
        expect(send().disabled).toBe(true)
        await act(async () => fireEvent.focus(send().parentElement as HTMLElement))
        await act(async () => {
            field.dispatchEvent(
                new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}),
            )
        })
        expect(onSubmit).not.toHaveBeenCalled()
        expect(await screen.findAllByText("Remove the file that failed to send")).not.toHaveLength(
            0,
        )

        view.rerender(
            <ChatComposer
                onSubmit={onSubmit}
                attachments={withRejection([])}
                inputRef={inputRef}
            />,
        )
        expect(screen.queryByText("Remove the file that failed to send")).toBeNull()
        expect(send().disabled).toBe(false)
    })
})

describe("Try again on a refused send", () => {
    const refused = (rejections: {name: string; reason: string}[], onSubmit = vi.fn()) => {
        const inputRef = createRef<RichChatInputHandle>()
        render(
            <ChatComposer
                onSubmit={onSubmit}
                attachments={withRejection(rejections)}
                inputRef={inputRef}
                error={{message: "Not sent.", retry: true, onDismiss: vi.fn()}}
            />,
        )
        return {inputRef, onSubmit}
    }

    it("sends the kept draft through the composer's Send and clears the field", async () => {
        stubWindow()
        const {inputRef, onSubmit} = refused([])
        await screen.findByRole("textbox", {}, {timeout: 5_000})
        await act(async () => inputRef.current?.insertText("kept draft"))
        await act(async () => fireEvent.click(screen.getByRole("button", {name: "Try again"})))
        expect(onSubmit).toHaveBeenCalledWith("kept draft")
        expect(inputRef.current?.getMarkdown().trim()).toBe("")
    })

    it("holds while a file failed, as Send does, and says why", async () => {
        stubWindow()
        const {inputRef, onSubmit} = refused([{name: "app.dmg", reason: "Too large"}])
        await screen.findByRole("textbox", {}, {timeout: 5_000})
        await act(async () => inputRef.current?.insertText("kept draft"))
        const retry = screen.getByRole("button", {name: "Try again"}) as HTMLButtonElement
        expect(retry.disabled).toBe(true)
        // A kit tooltip, not a native title, says why.
        expect(retry.title).toBe("")
        await act(async () => fireEvent.pointerMove(retry.parentElement!))
        expect((await screen.findByRole("tooltip", {}, {timeout: 2_000})).textContent).toBe(
            "Remove the file that failed to send",
        )
        await act(async () => fireEvent.click(retry))
        expect(onSubmit).not.toHaveBeenCalled()
    })
})
