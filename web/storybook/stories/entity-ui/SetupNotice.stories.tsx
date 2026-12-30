import {Button} from "@agenta/ui/ui"
import {ArrowClockwise} from "@phosphor-icons/react"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {SetupNotice} from "../../../packages/agenta-entity-ui/src/DrillInView/SchemaControls/agentTemplate/SetupNotice"

/** The top of an integration, MCP server or secret view that needs setup. */
const meta = {
    title: "@agenta/entity-ui/AgentTemplate/SetupNotice",
    component: SetupNotice,
    parameters: {layout: "padded"},
    decorators: [
        (Story) => (
            <div className="w-72">
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof SetupNotice>

export default meta
type Story = StoryObj<typeof meta>

const MISSING = {
    title: "Choose a LinkedIn account",
    body: "This agent was saved with a LinkedIn account that is not in this project. It runs without LinkedIn until you connect or choose an account.",
}

export const Missing: Story = {args: MISSING}

export const CannotFix: Story = {args: {...MISSING, ask: "Ask a project admin to set this up."}}

export const SignInNeeded: Story = {
    args: {
        title: "Sign in to LinkedIn again",
        body: "The shared account is not signed in. The agent runs without LinkedIn until you reconnect it.",
        action: (
            <Button size="compact">
                <ArrowClockwise data-icon="inline-start" />
                Reconnect
            </Button>
        ),
    },
}
