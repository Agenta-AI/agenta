import type {Meta, StoryObj} from "@storybook/nextjs"

import {TestSessionCard} from "../../../../mobile/src/features/builder-page/TestSessionCard"

const SESSION = {project_id: "p", session_id: "s-test", name: "Summary of unread email"}

/**
 * The builder's test session in the chat (K-03): the look of the change card, the state on the
 * first line, "{session} · {agent}" on the second, and "View". Drawn at the chat column width.
 */
const meta = {
    title: "BuilderLayout/builder-page/Test session card",
    component: TestSessionCard,
    parameters: {layout: "centered"},
    decorators: [
        (Story) => (
            <div className="w-[450px] bg-background p-4">
                <Story />
            </div>
        ),
    ],
    args: {
        status: "running",
        session: SESSION,
        agentName: "Email Summary",
        onView: () => undefined,
    },
} satisfies Meta<typeof TestSessionCard>

export default meta
type Story = StoryObj<typeof meta>

/** The session runs: the tile shows a spinner. */
export const Running: Story = {}
export const Completed: Story = {args: {status: "completed"}}
/** The tile takes the destructive tint. */
export const Failed: Story = {args: {status: "failed"}}
export const Cancelled: Story = {args: {status: "cancelled"}}
/** The session waits for an answer from the person. */
export const Paused: Story = {args: {status: "paused"}}
export const Lost: Story = {args: {status: "lost"}}
