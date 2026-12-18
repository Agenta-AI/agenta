// @vitest-environment jsdom
import {createRef} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DEFAULT_ATTACHMENT_LIMITS} from "../../../../src/assets/attachmentRules"
import {ChatComposer} from "../../../../src/components/ChatComposer"
import {
    DEFAULT_COMPOSER_FEATURES,
    resolveComposerFeatures,
} from "../../../../src/components/composer/features"
import type {useComposerAttachments} from "../../../../src/hooks/useComposerAttachments"

import {stubWindow} from "./media"

afterEach(cleanup)

const attachments = {
    uploadsEnabled: true,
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

const model = {
    groups: [{key: "a", label: "Anthropic", options: [{value: "sonnet", label: "Sonnet 5.5"}]}],
    value: "sonnet",
    onPick: vi.fn(),
}

describe("the composer's feature switches", () => {
    it("are all on by default, and a host passes only what it turns off", () => {
        expect(Object.values(DEFAULT_COMPOSER_FEATURES).every(Boolean)).toBe(true)
        expect(resolveComposerFeatures({slash: false})).toEqual({
            ...DEFAULT_COMPOSER_FEATURES,
            slash: false,
        })
    })

    it("draw the + and the model button when on", async () => {
        stubWindow()
        render(<ChatComposer onSubmit={vi.fn()} attachments={attachments} model={model} />)
        expect(
            await screen.findByRole("button", {name: "Add files and more"}, {timeout: 5_000}),
        ).toBeTruthy()
        expect(screen.getByRole("button", {name: /^Model: Sonnet 5\.5/})).toBeTruthy()
    })

    it("drop /model from the / list when the model menu is off", async () => {
        stubWindow()
        const inputRef = createRef<RichChatInputHandle>()
        const commands = [
            {
                key: "commands",
                title: "Commands",
                items: [
                    {key: "model", label: "/model", kind: "action" as const, onSelect: vi.fn()},
                    {key: "new", label: "/new", kind: "action" as const, onSelect: vi.fn()},
                ],
            },
        ]
        render(
            <ChatComposer
                onSubmit={vi.fn()}
                attachments={attachments}
                model={model}
                inputRef={inputRef}
                slashCommands={commands}
                features={{modelPicker: false}}
            />,
        )
        await screen.findByRole("combobox", {}, {timeout: 5_000})
        await act(async () => {
            inputRef.current?.focus()
            inputRef.current?.insertText("/")
        })
        const options = (await screen.findAllByRole("option", {}, {timeout: 5_000})).map(
            (o) => o.textContent,
        )
        expect(options.some((text) => text?.includes("/new"))).toBe(true)
        expect(options.some((text) => text?.includes("/model"))).toBe(false)
    }, 15_000)

    it("remove the control of each feature that is off", async () => {
        stubWindow()
        render(
            <ChatComposer
                onSubmit={vi.fn()}
                attachments={attachments}
                model={model}
                features={{attachments: false, mention: false, slash: false, modelPicker: false}}
            />,
        )
        await screen.findByRole("textbox", {}, {timeout: 5_000})
        expect(screen.queryByRole("button", {name: "Add files and more"})).toBeNull()
        expect(screen.queryByRole("button", {name: /^Model:/})).toBeNull()
        expect(document.querySelector('input[type="file"]')).toBeNull()
    })

    it("place a host's chip in the top row, 8px in from the edge", () => {
        stubWindow()
        render(
            <ChatComposer
                onSubmit={vi.fn()}
                attachments={attachments}
                header={<span data-testid="host-chip">HN Morning Briefer</span>}
            />,
        )
        const row = screen.getByTestId("host-chip").parentElement
        expect(row?.className).toContain("px-2")
        expect(row?.className).toContain("pt-2")
        expect(row?.className).toContain("gap-1")
    })

    it("draw no top row while no agent is chosen and the host adds no chip", () => {
        stubWindow()
        const {container} = render(
            <ChatComposer
                onSubmit={vi.fn()}
                attachments={attachments}
                agent={{
                    agents: [{id: "a", name: "Greeter"}],
                    currentId: null,
                    onChange: vi.fn(),
                    onRemove: vi.fn(),
                    renderMark: () => null,
                }}
            />,
        )
        expect(container.querySelector(".pt-2.px-2.gap-1")).toBeNull()
    })
})
