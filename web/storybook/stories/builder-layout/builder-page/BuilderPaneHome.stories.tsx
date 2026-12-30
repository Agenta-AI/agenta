import type {Meta, StoryObj} from "@storybook/nextjs"

import {BuilderPaneHome} from "../../../../mobile/src/features/builder-page/BuilderPaneHome"
import type {BuilderTab} from "../../../../mobile/src/features/builder-page/builderTabs"
import type {StoryScope} from "../../../.storybook/decorators/withAgentaData"
import {agentPickerQueries} from "../../../fixtures/agentPicker"

const noop = () => undefined

/**
 * The pane home (F3-03): what is open in this chat, the three most recently updated agents and
 * "Search all N agents", and the chat's Files, Settings and Configuration. The agent list is seeded, not mocked.
 */
const meta = {
    title: "BuilderLayout/builder-page/Pane home",
    component: BuilderPaneHome,
    parameters: {layout: "fullscreen", agenta: {queries: agentPickerQueries}},
    decorators: [
        (Story) => (
            <div className="h-[600px] w-[590px] bg-background">
                <Story />
            </div>
        ),
    ],
    args: {
        tabs: [],
        label: (tab: BuilderTab) => tab.name,
        onOpenTab: noop,
        onOpenAgent: noop,
        onOpenFiles: noop,
        onOpenSettings: noop,
        onOpenConfiguration: noop,
    },
} satisfies Meta<typeof BuilderPaneHome>

export default meta
type Story = StoryObj<typeof meta>

/** A new chat: nothing open yet. */
export const Empty: Story = {}

/** The builder created and changed agents in this chat. */
export const Filled: Story = {
    args: {
        tabs: [
            {kind: "agent", id: "agent-email", name: "Email Summary"},
            {kind: "files", id: "chat", name: ""},
        ],
        label: (tab: BuilderTab) => tab.name || "Files",
    },
}

/** A project with no agents: no agent rows and no search row. */
export const NoAgents: Story = {
    parameters: {
        agenta: {queries: (scope: StoryScope) => agentPickerQueries(scope, {empty: true})},
    },
}
