import type {PendingApproval} from "@agenta/chat/model"
import {AgentChanges} from "@agenta/chat/transcript"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {AgentaDataParameters} from "../../../.storybook/decorators/withAgentaData"
import {conflictQueries} from "../../../fixtures/builderLayout/card-data"
import {
    CLOSE_TICKET,
    GROUPED_CALLS,
    OWN_COMMIT,
    RESULT_PARTS,
    TWO_CALLS_ONE_BASE,
} from "../../../fixtures/builderLayout/card-states"
import {ApprovalDockDemo} from "../../dock/ApprovalDockDemo"

/**
 * Change results and docks (task 26): the five result rows of canvas C01, the grouped dock of
 * several calls, the read-only dock, and the same dock in an agent's own chat.
 */
const noop = () => undefined
const ACTIONS = {onView: noop, onRevert: noop, onTryAgain: noop}

const Demo = ({
    approvals,
    parts,
    readOnly,
}: {
    approvals?: PendingApproval[]
    parts?: unknown[][]
    readOnly?: boolean
}) => (
    <div data-testid="change-card" className="flex w-[480px] flex-col gap-3 bg-background p-4">
        {approvals ? (
            <ApprovalDockDemo
                approvals={approvals}
                className="w-full"
                access={
                    readOnly
                        ? {
                              kind: "read-only",
                              line: "Waiting for the owner or someone who can send in this chat.",
                          }
                        : undefined
                }
            />
        ) : null}
        {parts?.map((one, index) => (
            <AgentChanges key={index} parts={one} actions={ACTIONS} finished />
        ))}
    </div>
)

const meta = {
    title: "BuilderLayout/card-states/Change card states",
    component: Demo,
    parameters: {layout: "centered"},
} satisfies Meta<typeof Demo>

export default meta
type Story = StoryObj<typeof meta>

/** The results: the waiting, denied, conflict and read-only lines, and the saved pill. */
export const ResultRows: Story = {
    args: {
        parts: [
            [
                ...RESULT_PARTS.waiting,
                ...RESULT_PARTS.saved,
                ...RESULT_PARTS.denied,
                ...RESULT_PARTS.accessDenied,
                // Last: only the last call of a turn offers Try again.
                ...RESULT_PARTS.conflict,
            ],
        ],
        approvals: [GROUPED_CALLS[2]],
        readOnly: true,
    },
}

export const GroupedCard: Story = {args: {approvals: GROUPED_CALLS}}

/** A newer version landed after the builder read v4: the dock closes on its own. */
export const GroupedConflict: Story = {
    args: {approvals: GROUPED_CALLS},
    parameters: {
        agenta: {
            queries: (scope) => conflictQueries(scope.projectId),
        } satisfies AgentaDataParameters,
    },
}

export const TwoCallsOneBase: Story = {args: {parts: [TWO_CALLS_ONE_BASE]}}

export const ReadOnly: Story = {args: {approvals: [GROUPED_CALLS[0]], readOnly: true}}

/** The agent's own chat: the same dock for its own commit, and a tool call with no version. */
export const AgentOwnChat: Story = {args: {approvals: [OWN_COMMIT]}}
export const AgentToolCall: Story = {args: {approvals: [CLOSE_TICKET]}}
