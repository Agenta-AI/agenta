import type {PendingApproval} from "@agenta/chat/model"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {ApprovalDockDemo} from "./ApprovalDockDemo"

const EMAIL: PendingApproval = {
    approvalId: "apr-email",
    toolName: "gmail__GMAIL_SEND_EMAIL",
    input: {
        recipient_email: "dana@acme.com",
        subject: "Q3 numbers",
        body: "Hi Dana, the Q3 numbers are attached. Revenue is up 12% and churn is down.",
    },
}
const COMMAND: PendingApproval = {
    approvalId: "apr-bash",
    toolName: "bash",
    input: {command: "rm build/app.js build/app.css build/old.map"},
}
const CRM: PendingApproval = {
    approvalId: "apr-crm",
    toolName: "mcp__acme-crm__lookup_customer",
    input: {customer_id: "48213"},
    mcpTool: {server: "Acme CRM", toolName: "lookup_customer"},
}

/** The approval dock of the docks redesign: one dock per approval group above the composer. */
const meta = {
    title: "Chat/Docks/Approval dock",
    component: ApprovalDockDemo,
    parameters: {layout: "centered"},
} satisfies Meta<typeof ApprovalDockDemo>

export default meta
type Story = StoryObj<typeof meta>

export const OneStep: Story = {args: {approvals: [EMAIL]}}
export const ExternalServer: Story = {args: {approvals: [CRM]}}
export const SeveralSteps: Story = {args: {approvals: [EMAIL, COMMAND, CRM]}}
/** A draft in the composer: Approve turns to outline, so Send is the one filled button. */
export const Redirect: Story = {args: {approvals: [EMAIL], composerHasDraft: true}}
export const CheckingAccess: Story = {args: {approvals: [EMAIL], access: {kind: "checking"}}}
export const AccessUnknown: Story = {
    args: {approvals: [EMAIL], access: {kind: "unknown", retry: () => undefined}},
}
export const ReadOnly: Story = {
    args: {
        approvals: [EMAIL],
        access: {kind: "read-only", line: "Waiting for Maya or someone who can send in this chat."},
    },
}
export const AnotherSession: Story = {
    args: {
        approvals: [EMAIL],
        asker: {sessionName: "Weekly digest", ownerName: "Maya", openSession: () => undefined},
    },
}
export const AnotherSessionUntitled: Story = {
    args: {
        approvals: [{...EMAIL, toolName: ""}],
        asker: {sessionName: "Invoice follow-ups", ownerName: "Maya", openSession: () => undefined},
    },
}
export const Dark: Story = {args: {approvals: [EMAIL]}, globals: {theme: "dark"}}
