import type {UIMessage} from "ai"
import {describe, expect, it} from "vitest"

import {getPendingApprovals} from "../../../src/model/approvals"
import approvalTurnFixture from "../fixtures/approvalTurn.json"

describe("getPendingApprovals", () => {
    it("returns pending approvals in transcript order", () => {
        const messages = approvalTurnFixture as UIMessage[]
        expect(getPendingApprovals(messages)).toEqual([
            {approvalId: "appr_1", toolName: "delete_file", input: {path: "notes.txt"}},
            {approvalId: "appr_2", toolName: "send_mail", input: {to: "a@b.com"}},
        ])
    })

    it("finds approvals before a trailing user message", () => {
        const messages = [
            ...(approvalTurnFixture as UIMessage[]),
            {
                id: "u2",
                role: "user",
                parts: [{type: "text", text: "hi"}],
            } as unknown as UIMessage,
        ]
        expect(getPendingApprovals(messages)).toEqual([
            {approvalId: "appr_1", toolName: "delete_file", input: {path: "notes.txt"}},
            {approvalId: "appr_2", toolName: "send_mail", input: {to: "a@b.com"}},
        ])
    })

    it("is empty for an empty message list", () => {
        expect(getPendingApprovals([])).toEqual([])
    })

    // A gateway `run_tool` gate: the runner's configured tool key rides a sibling data part, apart
    // from the model's input, which may name the integration-prefixed action id.
    it("carries the runner's gateway tool key next to the model's input", () => {
        const input = {integration: "github", tool: "GITHUB_GET_ISSUE", arguments: {}}
        const messages = [
            {
                id: "a1",
                role: "assistant",
                parts: [
                    {
                        type: "tool-run_tool",
                        toolCallId: "call-1",
                        state: "approval-requested",
                        input,
                        approval: {id: "appr_1"},
                    },
                    {
                        type: "data-approval-gateway-tool",
                        id: "call-1",
                        data: {
                            toolCallId: "call-1",
                            approvalId: "appr_1",
                            gatewayTool: {integration: "github", toolKey: "GET_ISSUE"},
                        },
                    },
                ],
            } as unknown as UIMessage,
        ]
        const [approval] = getPendingApprovals(messages)
        expect(approval.input).toEqual(input)
        expect(approval.gatewayTool).toEqual({integration: "github", toolKey: "GET_ISSUE"})
    })

    // A user MCP tool: the server and the server's own tool name ride a sibling data part.
    it("carries the runner's MCP server and tool name", () => {
        const messages = [
            {
                id: "a1",
                role: "assistant",
                parts: [
                    {
                        type: "dynamic-tool",
                        toolName: "mcp__acme__prod__delete",
                        toolCallId: "call-1",
                        state: "approval-requested",
                        input: {id: 1},
                        approval: {id: "appr_1"},
                    },
                    {
                        type: "data-approval-mcp-tool",
                        id: "call-1",
                        data: {
                            toolCallId: "call-1",
                            approvalId: "appr_1",
                            mcpTool: {server: "acme__prod", toolName: "delete"},
                        },
                    },
                ],
            } as unknown as UIMessage,
        ]
        const [approval] = getPendingApprovals(messages)
        expect(approval.mcpTool).toEqual({server: "acme__prod", toolName: "delete"})
    })

    it.each(["done", "error"])("retires a stale approval after its continuation is %s", (state) => {
        const [, message] = approvalTurnFixture as UIMessage[]
        const stale = {
            ...message,
            metadata: {
                approvalContinuation: {
                    sourceExecutionId: "source-turn",
                    executionId: "continuation-turn",
                    state,
                    approvalIds: ["appr_1", "appr_2"],
                },
            },
        } as UIMessage

        expect(getPendingApprovals([stale])).toEqual([])
    })

    it("keeps a later interaction out of an earlier continuation's terminal sweep", () => {
        const [, message] = approvalTurnFixture as UIMessage[]
        const withLaterGate = {
            ...message,
            parts: [
                ...message.parts,
                {
                    type: "tool-create_issue",
                    toolCallId: "call_4",
                    state: "approval-requested",
                    input: {title: "Follow-up"},
                    approval: {id: "appr_3"},
                },
            ],
            metadata: {
                approvalContinuation: {
                    sourceExecutionId: "source-turn",
                    executionId: "continuation-turn",
                    state: "done",
                    approvalIds: ["appr_1", "appr_2"],
                },
            },
        } as UIMessage

        expect(getPendingApprovals([withLaterGate])).toEqual([
            {approvalId: "appr_3", toolName: "create_issue", input: {title: "Follow-up"}},
        ])
    })
})
