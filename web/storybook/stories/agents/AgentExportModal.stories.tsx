import type {ReactNode} from "react"

import {AgentExportForm} from "@/features/agents/AgentExportForm"
import {AgentExportError} from "@/features/agents/states/AgentExportError"
import {AgentExportSkeleton} from "@/features/agents/states/AgentExportSkeleton"
import type {AgentTemplateExportPreview} from "@agenta/entities/workflow"
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from "@agenta/ui/ui"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {expect, userEvent, within} from "storybook/test"

import {exportPreviewFixture} from "../../fixtures/agentExport"

const noop = () => undefined

/** The modal's own frame (`AgentExportModal`), with the body each state draws. */
const Frame = ({children}: {children: ReactNode}) => (
    <Dialog open>
        <DialogContent
            onOpenAutoFocus={(event) => event.preventDefault()}
            className="max-h-[calc(100dvh-32px)] max-w-content-sm gap-0 overflow-hidden p-0"
        >
            <DialogHeader className="gap-1 px-4 pb-3 pt-4 pr-12">
                <DialogTitle>Export SEO assistant</DialogTitle>
                <DialogDescription>Choose what goes into the template package.</DialogDescription>
            </DialogHeader>
            {children}
        </DialogContent>
    </Dialog>
)

const Loaded = ({
    preview,
    error = null,
}: {
    preview: AgentTemplateExportPreview
    error?: string | null
}) => (
    <Frame>
        <AgentExportForm
            preview={preview}
            busy={null}
            error={error}
            onExport={noop}
            onPrepareWithBuilder={noop}
        />
    </Frame>
)

const clean = (): AgentTemplateExportPreview => {
    const preview = exportPreviewFixture()
    return {
        ...preview,
        contents: {
            ...preview.contents,
            instructions: {...preview.contents.instructions, content: "You plan SEO articles."},
            agent_files: [],
        },
        excluded: [],
        possible_secrets: [],
        is_scan_incomplete: false,
        possible_secrets_note: null,
    }
}

const meta = {
    title: "Agents/Export agent modal",
    component: Loaded,
    parameters: {layout: "fullscreen"},
    args: {preview: exportPreviewFixture()},
} satisfies Meta<typeof Loaded>

export default meta
type Story = StoryObj<typeof meta>

/** Every section: possible secrets in each place, an incomplete scan, unselectable files. */
export const WithNotices: Story = {
    play: async () => {
        const body = within(document.body)
        await userEvent.click(await body.findByRole("checkbox", {name: "guides"}))
        await expect(body.getByRole("checkbox", {name: "guides/tone.md"})).toBeChecked()
        await expect(body.getByRole("checkbox", {name: "reports/q1.pdf"})).toBeDisabled()
    },
}

/** A clean agent: no possible secrets, no files, nothing left out. */
export const Clean: Story = {args: {preview: clean()}}

/** The server refused the export; the modal keeps the choices and shows its sentence. */
export const ExportRefused: Story = {
    args: {error: "Agent file 'guides' is a folder; select files only."},
}

/** A compact window: the actions stack, full width. */
export const CompactWindow: Story = {
    parameters: {viewport: {defaultViewport: "mobile2"}},
}

/** The preview is loading. */
export const Loading: Story = {
    render: () => (
        <Frame>
            <div className="px-4 pb-4">
                <AgentExportSkeleton />
            </div>
        </Frame>
    ),
}

/** The preview could not load. */
export const LoadFailed: Story = {
    render: () => (
        <Frame>
            <div className="px-4 pb-4">
                <AgentExportError message="Agent not found." onRetry={noop} />
            </div>
        </Frame>
    ),
}
