import {useState, type ReactNode} from "react"

import {DEFAULT_ATTACHMENT_LIMITS} from "@agenta/chat/assets"
import {ChatComposer, type ComposerAgent, type ComposerModel} from "@agenta/chat/components"
import type {useComposerAttachments} from "@agenta/chat/hooks"
import type {Meta, StoryObj} from "@storybook/nextjs"

/** The one chat composer, with mocked hosts. Each story is a state from the composer redesign. */
const meta = {
    title: "@agenta/chat/ChatComposer",
    component: ChatComposer,
    parameters: {layout: "padded"},
} satisfies Meta<typeof ChatComposer>

export default meta
type Story = StoryObj<typeof meta>

const pdf = new File([new Uint8Array(2_400_000)], "quarterly-financial-report-final-v3.pdf", {
    type: "application/pdf",
})

const attachmentsWith = (
    files: ReturnType<typeof useComposerAttachments>["files"] = [],
    rejections: ReturnType<typeof useComposerAttachments>["rejections"] = [],
) =>
    ({
        uploadsEnabled: true,
        files,
        rejections,
        limits: DEFAULT_ATTACHMENT_LIMITS,
        atMax: false,
        attachmentsSettled: true,
        uploadBlockReason: undefined,
        addFiles: () => {},
        removeFile: () => {},
        dismissRejection: () => {},
        uploads: {retry: () => {}, canRetry: () => true},
    }) as unknown as ReturnType<typeof useComposerAttachments>

const model: ComposerModel = {
    groups: [
        {
            key: "anthropic",
            label: "Claude",
            iconKey: "anthropic",
            options: [
                {value: "claude-sonnet-5-5", label: "Sonnet 5.5"},
                {value: "claude-opus-5-5", label: "Opus 5.5"},
            ],
        },
    ],
    value: "claude-sonnet-5-5",
    onPick: () => {},
    onAddProvider: () => {},
}

const Frame = ({children}: {children: ReactNode}) => <div className="w-[720px]">{children}</div>

export const Empty: Story = {
    args: {onSubmit: () => {}, attachments: attachmentsWith(), model},
    render: (args) => (
        <Frame>
            <ChatComposer {...args} />
        </Frame>
    ),
}

export const WithFiles: Story = {
    args: {
        onSubmit: () => {},
        model,
        attachments: attachmentsWith(
            [
                {uid: "a", name: pdf.name, status: "done", originFileObj: pdf},
                {uid: "b", name: "notes.md", status: "uploading", percent: 42},
                {uid: "c", name: "archive.zip", status: "error", error: "Upload failed"},
            ],
            [{name: "movie.mov", reason: "Too large · max 10 MB"}],
        ),
    },
    render: Empty.render,
}

export const SendError: Story = {
    args: {
        onSubmit: () => {},
        model,
        attachments: attachmentsWith(),
        initialMarkdown: "Summarize the Q3 deck",
        error: {message: "Message wasn't sent. Try again.", onRetry: () => {}, onDismiss: () => {}},
    },
    render: Empty.render,
}

const AgentChipDemo = () => {
    const [currentId, setCurrentId] = useState<string | null>("a1")
    const agent: ComposerAgent = {
        agents: [
            {id: "a1", name: "Support triage"},
            {id: "a2", name: "Release notes writer"},
        ],
        currentId,
        onChange: setCurrentId,
        onRemove: () => setCurrentId(null),
        renderMark: (id, size) => (
            <span
                className="flex shrink-0 items-center justify-center rounded-sm bg-secondary text-caption font-medium"
                style={{width: size, height: size}}
            >
                {id === "a1" ? "S" : "R"}
            </span>
        ),
    }
    return (
        <Frame>
            <ChatComposer
                onSubmit={() => {}}
                attachments={attachmentsWith()}
                model={model}
                agent={agent}
                placeholder="Describe the job, or pick an agent"
            />
        </Frame>
    )
}

export const AgentChip: Story = {
    args: {onSubmit: () => {}, attachments: attachmentsWith()},
    render: () => <AgentChipDemo />,
}

/** Home and create surfaces: files and dictation only. */
export const FeaturesOff: Story = {
    args: {
        onSubmit: () => {},
        attachments: attachmentsWith(),
        model,
        features: {
            quotes: false,
            agentChip: false,
            modelPicker: false,
            slash: false,
            mention: false,
        },
    },
    render: Empty.render,
}

export const Streaming: Story = {
    args: {
        onSubmit: () => {},
        attachments: attachmentsWith(),
        model,
        streaming: true,
        onStop: () => {},
    },
    render: Empty.render,
}
