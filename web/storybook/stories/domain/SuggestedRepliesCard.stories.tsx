import {SuggestedRepliesCard} from "@agenta/chat/components"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {fn} from "storybook/test"

const meta = {
    title: "@agenta/chat/Domain/SuggestedRepliesCard",
    component: SuggestedRepliesCard,
    args: {onReply: fn(), onDismiss: fn()},
    parameters: {
        layout: "padded",
        docs: {
            description: {
                component:
                    "The one-tap replies an agent offers under its answer. A tap sends the reply " +
                    "as the person's message; the dismiss button hides the card and starts nothing.",
            },
        },
    },
    decorators: [
        (Story) => (
            <div className="w-[560px] max-w-full">
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof SuggestedRepliesCard>

export default meta
type Story = StoryObj<typeof meta>

export const OneReply: Story = {args: {replies: ["Open the daily agent"]}}

export const ThreeReplies: Story = {
    args: {replies: ["Open the daily agent", "Run it once now", "Stop here"]},
}

export const LongRepliesWrap: Story = {
    args: {
        replies: ["Send the weekly summary to the whole team every Monday", "Keep it to me only"],
    },
    decorators: [
        (Story) => (
            <div className="w-[320px]">
                <Story />
            </div>
        ),
    ],
}
