import {AgentExportDialog} from "@/features/agents/AgentExportDialog"
import {AgentExportForm} from "@/features/agents/AgentExportForm"
import {AgentExportError} from "@/features/agents/states/AgentExportError"
import {AgentExportSkeleton} from "@/features/agents/states/AgentExportSkeleton"
import type {AgentTemplateExportPreviewResult} from "@agenta/entities/workflow"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {expect, userEvent, within} from "storybook/test"

import {exportPreviewFixture} from "../../../mobile/tests/support/agentExportPreview"

const noop = () => undefined
const NAME = "SEO assistant"

const Loaded = ({
    preview,
    error = null,
}: {
    preview: AgentTemplateExportPreviewResult
    error?: {title: string; detail?: string} | null
}) => (
    <AgentExportDialog name={NAME} onClose={noop}>
        <AgentExportForm
            preview={preview}
            busy={null}
            error={error}
            onExport={noop}
            onPrepareWithBuilder={noop}
        />
    </AgentExportDialog>
)

const clean = (): AgentTemplateExportPreviewResult => {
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

/** Skills big enough that the package is over its byte limit before any agent file. */
const overLimit = (): AgentTemplateExportPreviewResult => {
    const preview = clean()
    return {...preview, limits: {...preview.limits, max_total_bytes: 2048}}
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

/** The selected parts are over the package limit: both actions wait until fewer are selected. */
export const OverLimit: Story = {args: {preview: overLimit()}}

/** The server refused the export; the modal keeps the choices and shows its sentence. */
export const ExportRefused: Story = {
    args: {
        error: {
            title: "Could not export the agent.",
            detail: "Agent file 'guides' is a folder; select files only.",
        },
    },
}

/** A compact window: the actions stack, full width. */
export const CompactWindow: Story = {
    globals: {viewport: {value: "mobile2", isRotated: false}},
}

/** The preview is loading. */
export const Loading: Story = {
    render: () => (
        <AgentExportDialog name={NAME} onClose={noop}>
            <div className="px-4 pb-4">
                <AgentExportSkeleton />
            </div>
        </AgentExportDialog>
    ),
}

/** The preview could not load. */
export const LoadFailed: Story = {
    render: () => (
        <AgentExportDialog name={NAME} onClose={noop}>
            <div className="px-4 pb-4">
                <AgentExportError
                    message="This agent does not exist, or you cannot see it."
                    onRetry={noop}
                />
            </div>
        </AgentExportDialog>
    ),
}
