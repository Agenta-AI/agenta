import {AgentConfigSkeleton} from "@agenta/entity-ui/drill-in"
import type {Meta, StoryObj} from "@storybook/nextjs"

const meta = {
    title: "@agenta/entity-ui/DrillIn/AgentConfigSkeleton",
    component: AgentConfigSkeleton,
    parameters: {layout: "padded"},
} satisfies Meta<typeof AgentConfigSkeleton>

export default meta

/** The agent's sections while they load, at the pane's width. */
export const InPane: StoryObj = {
    render: () => (
        <div className="max-w-[400px]">
            <AgentConfigSkeleton />
        </div>
    ),
}
