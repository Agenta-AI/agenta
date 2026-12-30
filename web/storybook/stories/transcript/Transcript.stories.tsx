import type {TranscriptFeatures} from "@agenta/chat/transcript"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {StoryScope} from "../../.storybook/decorators/withAgentaData"
import {mcpQueries} from "../../fixtures/builderLayout/mcp-subagents"

import {STATES} from "./transcriptStates"
import {TranscriptStateView, type StateId} from "./TranscriptStateView"

interface BoardProps {
    /** Every state whose id starts with this shows. */
    area: string
    /** 768 is a chat page, 320 the Builder pane, 343 a phone. */
    width: 768 | 343 | 320
    features?: Partial<TranscriptFeatures>
}

const isStateId = (id: string): id is StateId => Object.hasOwn(STATES, id)

const Board = ({area, width, features}: BoardProps) => (
    <div className="flex flex-col gap-12" style={{width}}>
        {Object.keys(STATES)
            .filter(isStateId)
            .filter((id) => id.startsWith(`${area}-`))
            .map((id) => (
                <TranscriptStateView key={id} id={id} features={features} />
            ))}
    </div>
)

const meta = {
    title: "@agenta/chat/Transcript",
    component: Board,
    parameters: {layout: "padded"},
    args: {width: 768},
    argTypes: {width: {control: "inline-radio", options: [768, 343, 320]}},
} satisfies Meta<typeof Board>

export default meta
type Story = StoryObj<typeof meta>

export const Sending: Story = {args: {area: "sm"}}
export const Messages: Story = {args: {area: "msg"}}
export const Running: Story = {args: {area: "run"}}
export const Timeline: Story = {args: {area: "act"}}
/** Each person uses their own sign-in, and this reader has none: Sign in opens it. */
export const McpOwnSignIn: Story = {
    args: {area: "act-mcp-own"},
    parameters: {agenta: {queries: (scope: StoryScope) => mcpQueries(scope)}},
}
export const Changes: Story = {args: {area: "chg"}}
export const Failures: Story = {args: {area: "err"}}
export const ChildSessions: Story = {args: {area: "ch"}}
export const ReadOnly: Story = {args: {area: "ro"}}
/** Every feature off: the messages alone. */
export const FeaturesOff: Story = {
    args: {
        area: "msg",
        features: {
            timeline: false,
            thoughts: false,
            metaLine: false,
            feedback: false,
            quoteReply: false,
            childSessions: false,
            changeCards: false,
            imageCards: false,
            fileHoverCard: false,
            suggestions: false,
            floatingBar: false,
        },
    },
}
