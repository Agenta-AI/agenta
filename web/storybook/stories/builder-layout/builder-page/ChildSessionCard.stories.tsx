import type {Meta, StoryObj} from "@storybook/nextjs"

import {ChildSessionCard} from "../../../../mobile/src/features/chat/ChildSessionCard"

const SESSION = {project_id: "p", session_id: "s-test", name: "Summary of unread email"}

/** A session the agent started, as one row under the turn. A click opens the session. */
const meta = {
    title: "BuilderLayout/builder-page/Child session card",
    component: ChildSessionCard,
    parameters: {layout: "centered"},
    decorators: [
        (Story) => (
            <div className="w-[560px] bg-background p-4">
                <Story />
            </div>
        ),
    ],
    args: {
        session: SESSION,
        agentName: "Email Summary",
        status: "waiting",
        onOpen: () => undefined,
    },
} satisfies Meta<typeof ChildSessionCard>

export default meta
type Story = StoryObj<typeof meta>

export const Waiting: Story = {}
export const Started: Story = {args: {status: "started"}}
export const Replied: Story = {args: {status: "replied"}}
/** The status takes the destructive tone. */
export const Failed: Story = {args: {status: "failed"}}
export const Stopped: Story = {args: {status: "stopped"}}
/** No agent to open it with: no caret, no hover. */
export const NotOpenable: Story = {args: {onOpen: undefined, agentName: ""}}
