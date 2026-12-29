/**
 * @vitest-environment jsdom
 */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../src/assets/attachmentRules"
import {isComposerRunStoppable} from "../../src/assets/composerRunState"
import {ChatComposer} from "../../src/components/ChatComposer"
import QueuedMessagesDock from "../../src/components/QueuedMessagesDock"
import type {useComposerAttachments} from "../../src/hooks/useComposerAttachments"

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

const renderComposer = async ({
    localStreaming,
    serverBusy = false,
    queued = false,
    busyActions,
}: {
    localStreaming: boolean
    serverBusy?: boolean
    queued?: boolean
    busyActions?: {label: string; onSubmit: (text: string) => void}[]
}) => {
    const onStop = vi.fn()
    const streaming = isComposerRunStoppable({
        localStreaming,
        serverBusy,
        waitingOnUser: false,
    })
    render(
        <>
            {queued ? (
                <QueuedMessagesDock
                    queued={[
                        {
                            id: "queued-1",
                            text: "run this next",
                            source: "server",
                            editable: false,
                        },
                    ]}
                    onRemove={vi.fn()}
                />
            ) : null}
            <ChatComposer
                onSubmit={vi.fn()}
                attachments={attachments}
                streaming={streaming}
                onStop={onStop}
                busyActions={busyActions}
            />
        </>,
    )
    await screen.findByRole("button", {name: "Stop"}, {timeout: 5_000})
    return onStop
}

describe("ChatComposer running controls", () => {
    it("stops only the run of the composer that owns Escape when two are on screen", async () => {
        const stops = [vi.fn(), vi.fn()]
        // The host's rule: the composer that holds the focus owns the key.
        const owns = (root: Element) => root.contains(document.activeElement)
        render(
            <>
                {stops.map((onStop, at) => (
                    <div key={at} data-testid={`chat-${at}`}>
                        <ChatComposer
                            onSubmit={vi.fn()}
                            attachments={attachments}
                            streaming
                            onStop={onStop}
                            ownsStopShortcut={owns}
                        />
                    </div>
                ))}
            </>,
        )
        const stopButtons = await screen.findAllByRole("button", {name: "Stop"}, {timeout: 5_000})
        stopButtons[1].focus()
        fireEvent.keyDown(document, {key: "Escape"})
        expect(stops[0]).not.toHaveBeenCalled()
        expect(stops[1]).toHaveBeenCalledOnce()
    })

    it("keeps Stop and Escape on a fresh session's first running turn", async () => {
        const onStop = await renderComposer({localStreaming: true})

        expect(screen.getByRole("button", {name: "Stop"}).getAttribute("aria-keyshortcuts")).toBe(
            "Escape",
        )
        fireEvent.keyDown(document, {key: "Escape"})
        expect(onStop).toHaveBeenCalledOnce()
    })

    it("keeps Stop and Escape beside Queue and Steer for a durable queued turn", async () => {
        const onStop = await renderComposer({
            localStreaming: false,
            serverBusy: true,
            queued: true,
            busyActions: [
                {label: "Queue", onSubmit: vi.fn()},
                {label: "Steer", onSubmit: vi.fn()},
            ],
        })

        expect(screen.getByText("1 queued message")).toBeTruthy()
        expect(screen.getByRole("button", {name: "Queue"})).toBeTruthy()
        expect(screen.getByRole("button", {name: "Steer"})).toBeTruthy()
        expect(screen.getByRole("button", {name: "Stop"})).toBeTruthy()
        fireEvent.keyDown(document, {key: "Escape"})
        expect(onStop).toHaveBeenCalledOnce()
    })
})

describe("queued row Send now", () => {
    it("targets the chosen row and shows the error its host puts on it", () => {
        const sendNow = vi.fn()
        const remove = vi.fn()
        const {rerender} = render(
            <QueuedMessagesDock
                queued={[
                    {id: "older", text: "older message", source: "server"},
                    {id: "selected", text: "chosen message", source: "server"},
                ]}
                onSendNow={sendNow}
                onRemove={remove}
                touch
            />,
        )
        fireEvent.click(screen.getAllByRole("button", {name: "Send now"})[1])
        expect(sendNow).toHaveBeenCalledWith("selected")
        expect(remove).not.toHaveBeenCalled()
        rerender(
            <QueuedMessagesDock
                queued={[
                    {id: "older", text: "older message", source: "server"},
                    {
                        id: "selected",
                        text: "chosen message",
                        source: "server",
                        error: "Couldn't send this message now. Try again.",
                    },
                ]}
                onSendNow={sendNow}
                onRemove={remove}
                touch
            />,
        )
        expect(screen.getByRole("alert").textContent).toBe(
            "Couldn't send this message now. Try again.",
        )
        expect(screen.getByText("older message")).toBeTruthy()
        fireEvent.click(screen.getAllByRole("button", {name: "Send now"})[1])
        expect(sendNow).toHaveBeenCalledTimes(2)
    })

    it("does not offer the server action on a local fallback row", () => {
        render(
            <QueuedMessagesDock
                queued={[{id: "local", text: "draft", source: "local"}]}
                onSendNow={vi.fn()}
                onRemove={vi.fn()}
            />,
        )
        expect(screen.queryByRole("button", {name: "Send now"})).toBeNull()
    })
})
