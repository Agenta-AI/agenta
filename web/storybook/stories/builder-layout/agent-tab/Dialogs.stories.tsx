import type {Meta, StoryObj} from "@storybook/nextjs"

// Imported from source: the package barrel does not re-export the agent tab's views.
import {RemoveFromAgentDialog} from "../../../../packages/agenta-entity-ui/src/DrillInView/SchemaControls/agentTemplate/views/RemoveFromAgentDialog"

const noop = () => undefined

const meta = {
    title: "BuilderLayout/agent-tab/Dialogs",
    component: RemoveFromAgentDialog,
    parameters: {layout: "padded"},
} satisfies Meta<typeof RemoveFromAgentDialog>

export default meta
type Story = StoryObj<typeof meta>

/** The one question before an item leaves the agent. */
export const RemoveFromAgent: Story = {
    args: {
        open: true,
        name: "Zendesk",
        body: "The connection stays in the project.",
        onConfirm: noop,
        onCancel: noop,
    },
}
