import type {Meta, StoryObj} from "@storybook/nextjs"

import {TestSessionMention} from "../../../../mobile/src/features/builder-page/TestSessionMention"

const SESSION = {project_id: "p", session_id: "s-test", name: "Summary of unread email"}

/**
 * The builder's test session in the chat (R2): a pill on the session's name. Here no answer names
 * it, so it shows in its sentence under the answer. Hover previews the receipt; a click opens it.
 */
const meta = {
    title: "BuilderLayout/builder-page/Test session pill",
    component: TestSessionMention,
    parameters: {layout: "centered"},
    decorators: [
        (Story) => (
            <div className="w-[450px] bg-background p-4">
                <Story />
            </div>
        ),
    ],
    args: {
        callId: "call-test",
        status: "running",
        session: SESSION,
        agentName: "Email Summary",
        onView: () => undefined,
    },
} satisfies Meta<typeof TestSessionMention>

export default meta
type Story = StoryObj<typeof meta>

/** The session runs: the pill shows a spinner. */
export const Running: Story = {}
export const Completed: Story = {args: {status: "completed"}}
/** The pill's icon takes the destructive tone. */
export const Failed: Story = {args: {status: "failed"}}
export const Cancelled: Story = {args: {status: "cancelled"}}
/** The session waits for an answer from the person. */
export const Paused: Story = {args: {status: "paused"}}
export const Lost: Story = {args: {status: "lost"}}
