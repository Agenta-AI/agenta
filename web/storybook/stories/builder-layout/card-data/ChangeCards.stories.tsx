import type {PendingApproval} from "@agenta/chat/model"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {AgentaDataParameters} from "../../../.storybook/decorators/withAgentaData"
import {
    ADD_MCP_SERVER,
    ADD_SKILL,
    CHANGE_MODEL,
    CHANGE_PERMISSION,
    conflictQueries,
    EDIT_INSTRUCTIONS,
    EDIT_INSTRUCTIONS_NO_PREVIEW,
    EDIT_SKILL_FILE,
    REMOVE_INTEGRATION,
    SEVERAL_CHANGES,
} from "../../../fixtures/builderLayout/card-data"
import {ApprovalDockDemo} from "../../dock/ApprovalDockDemo"

/** Builder agent changes in the approval dock: the rows, the diff forms and the risk lines. */
const ChangeCardDemo = ({approval}: {approval: PendingApproval}) => (
    <div data-testid="change-card" className="bg-background p-4">
        <ApprovalDockDemo approvals={[approval]} className="w-[480px]" />
    </div>
)

const meta = {
    title: "BuilderLayout/card-data/Change cards",
    component: ChangeCardDemo,
    parameters: {layout: "centered"},
} satisfies Meta<typeof ChangeCardDemo>

export default meta
type Story = StoryObj<typeof meta>

export const EditInstructions: Story = {args: {approval: EDIT_INSTRUCTIONS}}
export const EditSkillFile: Story = {args: {approval: EDIT_SKILL_FILE}}
export const ChangeModel: Story = {args: {approval: CHANGE_MODEL}}
export const AddSkill: Story = {args: {approval: ADD_SKILL}}
export const AddMcpServer: Story = {args: {approval: ADD_MCP_SERVER}}
export const ChangePermission: Story = {args: {approval: CHANGE_PERMISSION}}
export const RemoveIntegration: Story = {args: {approval: REMOVE_INTEGRATION}}
export const NoPreview: Story = {args: {approval: EDIT_INSTRUCTIONS_NO_PREVIEW}}
export const SeveralChanges: Story = {args: {approval: SEVERAL_CHANGES}}

/** A newer version landed after the builder read v4: the dock closes on its own. */
export const Conflict: Story = {
    args: {approval: CHANGE_MODEL},
    parameters: {
        agenta: {
            queries: (scope) => conflictQueries(scope.projectId),
        } satisfies AgentaDataParameters,
    },
}
