import type {PendingApproval} from "@agenta/chat/model"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {
    BUILDER_EDIT_NO_PREVIEW,
    BUILDER_EDIT_WITH_PREVIEW,
} from "../../../fixtures/builderLayout/first-builder-edit"
import {ApprovalDockDemo} from "../../dock/ApprovalDockDemo"

/**
 * A builder edit in the approval dock: the old and new values of the server preview, or the
 * proposed values with a note when the call has no preview.
 */
const ChangeCardDemo = ({approval}: {approval: PendingApproval}) => (
    <div data-testid="change-card" className="bg-background p-4">
        <ApprovalDockDemo approvals={[approval]} className="w-[460px]" />
    </div>
)

const meta = {
    title: "BuilderLayout/first-builder-edit/Change card",
    component: ChangeCardDemo,
    parameters: {layout: "centered"},
} satisfies Meta<typeof ChangeCardDemo>

export default meta
type Story = StoryObj<typeof meta>

export const WithPreview: Story = {args: {approval: BUILDER_EDIT_WITH_PREVIEW}}
export const NoPreview: Story = {args: {approval: BUILDER_EDIT_NO_PREVIEW}}
