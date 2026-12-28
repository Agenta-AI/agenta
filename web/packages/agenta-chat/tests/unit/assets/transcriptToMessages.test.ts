import {findCustomMcpEndpoint, type MCPEndpoint} from "@agenta/entities/mcpEndpoint"
import type {
    SessionInteractionRowState,
    SessionInteractionRowStates,
    SessionRecord,
} from "@agenta/entities/session"
import {interactionStatesFromWatchEvent} from "@agenta/entities/session"
import {CLIENT_TOOL_INTERACTION_ENDED_OUTPUT} from "@agenta/shared/clientTools"
import {projectIdAtom} from "@agenta/shared/state"
import type {UIMessage} from "ai"
import {getDefaultStore} from "jotai"
import {afterEach, describe, expect, it} from "vitest"

import {getMessageTraceIds} from "../../../src/assets/trace"
import {
    attachmentContentUrl,
    reconcileInteractionRowStates,
    transcriptToMessages,
} from "../../../src/assets/transcriptToMessages"
import {getPendingApprovals} from "../../../src/model/approvals"
import {readMcpServerNotice} from "../../../src/model/mcpServerNotice"
import {buildTurnRenderItems, executedToolIdentities} from "../../../src/model/renderModel"

import abandonedFormSession from "./__fixtures__/abandonedFormSession.json"

const record = (
    id: string,
    payload: Record<string, unknown>,
    sender = "agent",
    turnId: string | null = null,
): SessionRecord => ({
    id,
    session_id: "session-1",
    project_id: "project-1",
    event_index: null,
    sender,
    session_update: String(payload.type),
    payload,
    turn_id: turnId,
    created_at: null,
})

const firstAssistantMetadata = (
    messages: UIMessage[] | null,
): Record<string, unknown> | undefined =>
    messages?.find((message) => message.role === "assistant")?.metadata as
        | Record<string, unknown>
        | undefined

describe("transcriptToMessages", () => {
    it("replays the approved-content manifest as the egress's sibling data part", () => {
        // `tool-approval-request` is a strict object, so the manifest cannot ride the approval
        // itself; replay must mirror the live data part or a reload loses the card.
        const manifest = {
            version: 1,
            files: [{relativePath: "notes.md", bytes: 12, digest: "abc", executableBit: false}],
            diffs: [],
            totalBytes: 12,
            contentDigest: "def",
        }
        const messages = transcriptToMessages([
            record("record-call", {
                type: "tool_call",
                id: "tool-1",
                name: "commit_revision",
                input: {},
            }),
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1", manifest},
            }),
        ])
        const parts = (messages?.[0].parts ?? []) as unknown as Record<string, unknown>[]

        expect(parts[0].state).toBe("approval-requested")
        const data = parts.find((p) => p.type === "data-approval-manifest")?.data as Record<
            string,
            unknown
        >
        expect(data).toBeDefined()
        expect(data.toolCallId).toBe("tool-1")
        expect(data.manifest).toEqual(manifest)
    })

    it("replays the server change preview, so the durable path gets old and new values", () => {
        const preview = {applies: true, operations: [{index: 0, applies: true}], changes: []}
        const messages = transcriptToMessages([
            record("record-call", {
                type: "tool_call",
                id: "tool-1",
                name: "edit_agent_config",
                input: {agent: "x", operations: []},
            }),
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1", preview},
            }),
        ])
        const [gate] = getPendingApprovals(messages ?? [])
        expect(gate.toolName).toBe("edit_agent_config")
        expect(gate.changePreview).toEqual(preview)
    })

    it("replays a gateway gate's resolved tool key apart from the model's input", () => {
        const input = {integration: "github", tool: "GITHUB_GET_ISSUE", arguments: {}}
        const messages = transcriptToMessages([
            record("record-call", {type: "tool_call", id: "tool-1", name: "run_tool", input}),
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {
                    toolCallId: "tool-1",
                    display: "github.GET_ISSUE",
                    integration: "github",
                    tool: "GET_ISSUE",
                    readOnly: true,
                    toolCall: {id: "tool-1", name: "run_tool", resolvedName: "run_tool", input},
                },
            }),
        ])
        const [gate] = getPendingApprovals(messages ?? [])
        expect(gate.input).toEqual(input)
        expect(gate.gatewayTool).toEqual({integration: "github", toolKey: "GET_ISSUE"})
    })

    it("replays the account the runner names for an integration with several", () => {
        const input = {integration: "gmail", tool: "SEND_EMAIL", arguments: {}}
        const messages = transcriptToMessages([
            record("record-call", {type: "tool_call", id: "tool-1", name: "run_tool", input}),
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {
                    toolCallId: "tool-1",
                    display: "gmail (work).SEND_EMAIL",
                    integration: "gmail",
                    account: "work",
                    tool: "SEND_EMAIL",
                    readOnly: false,
                    toolCall: {id: "tool-1", name: "run_tool", resolvedName: "run_tool", input},
                },
            }),
        ])
        const [gate] = getPendingApprovals(messages ?? [])
        expect(gate.gatewayTool).toEqual({
            integration: "gmail",
            toolKey: "SEND_EMAIL",
            account: "work",
        })
    })

    it("replays an MCP gate's server and the server's own tool name", () => {
        const messages = transcriptToMessages([
            record("record-call", {
                type: "tool_call",
                id: "tool-1",
                name: "mcp__acme__prod__delete",
                input: {id: 1},
            }),
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {
                    toolCallId: "tool-1",
                    mcpServer: "acme__prod",
                    mcpToolName: "delete",
                    toolCall: {id: "tool-1", name: "mcp__acme__prod__delete", input: {id: 1}},
                },
            }),
        ])
        const [gate] = getPendingApprovals(messages ?? [])
        expect(gate.mcpTool).toEqual({server: "acme__prod", toolName: "delete"})
        expect(gate.gatewayTool).toBeUndefined()
    })

    it("replays no MCP tool when the gate does not name one", () => {
        const messages = transcriptToMessages([
            record("record-call", {type: "tool_call", id: "tool-1", name: "mcp__acme__x"}),
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1", mcpServer: "acme"},
            }),
        ])
        const [gate] = getPendingApprovals(messages ?? [])
        expect(gate.mcpTool).toBeUndefined()
    })

    it("returns null for an empty transcript", () => {
        expect(transcriptToMessages([])).toBeNull()
    })

    it("returns null when records carry no renderable payload", () => {
        expect(transcriptToMessages([record("r1", {type: "done"})])).toBeNull()
    })

    it("preserves a cancelled terminal as a neutral stopped turn", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "message", text: "partial answer"}),
            record("r2", {type: "done", stopReason: "cancelled"}),
        ])

        expect(messages).toHaveLength(1)
        expect(messages?.[0]).toMatchObject({
            role: "assistant",
            parts: [{type: "text", text: "partial answer"}],
            metadata: {runStopped: true},
        })
    })

    it("keeps a stopped carrier when cancellation lands before any content", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "done", stopReason: "cancelled"}),
        ])

        expect(messages).toEqual([
            expect.objectContaining({
                id: "r1",
                role: "assistant",
                parts: [],
                metadata: {runStopped: true},
            }),
        ])
    })

    it("does not read a turn a Steer cancelled as Stopped", () => {
        const pausedThenSteered = (cancelledBy?: string) =>
            transcriptToMessages([
                record("u1", {type: "message", text: "connect Linear"}, "user", "turn-1"),
                record(
                    "c1",
                    {type: "tool_call", id: "tc-1", name: "request_connection", input: {}},
                    "agent",
                    "turn-1",
                ),
                record("d1", {type: "done", stopReason: "paused"}, "agent", "turn-1"),
                record(
                    "d2",
                    {type: "done", stopReason: "cancelled", ...(cancelledBy ? {cancelledBy} : {})},
                    "agent",
                    "turn-2",
                ),
                record("u2", {type: "message", text: "say something"}, "user", "turn-3"),
            ])

        const steered = pausedThenSteered("steer")
        expect(steered?.map((message) => message.role)).toEqual(["user", "assistant", "user"])
        expect(steered?.[1].metadata?.runStopped).toBeUndefined()
        expect(steered?.[1].metadata?.runInterrupted).toBe(true)

        expect(pausedThenSteered()?.[1].metadata).toMatchObject({runStopped: true})
    })

    it("keeps a row for a content-free turn a Steer cancelled, to say it was interrupted", () => {
        const messages = transcriptToMessages([
            record("u1", {type: "message", text: "go"}, "user", "turn-1"),
            record(
                "d1",
                {type: "done", stopReason: "cancelled", cancelledBy: "steer"},
                "agent",
                "turn-1",
            ),
            record("u2", {type: "message", text: "do this instead"}, "user", "turn-2"),
        ])

        expect(messages?.map((message) => message.role)).toEqual(["user", "assistant", "user"])
        expect(messages?.[1].metadata).toMatchObject({runInterrupted: true})
    })

    it("suppresses an abort error when the same durable turn is explicitly user-stopped", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "error", message: "Request was aborted"}),
            record("r2", {type: "done", stopReason: "cancelled"}),
        ])

        expect(messages?.[0].metadata).toEqual({runStopped: true})
    })

    it("settles a paused approval as cancelled without interaction row state", () => {
        const messages = transcriptToMessages([
            record("r-call", {type: "tool_call", id: "tool-1", name: "bash", input: {}}),
            record("r-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1"},
            }),
            record("r-paused", {type: "done", stopReason: "paused"}),
            record("r-cancelled", {type: "done", stopReason: "cancelled"}),
        ])

        expect(messages?.[0]).toMatchObject({metadata: {runStopped: true}})
        expect(messages?.[0].parts[0]).toMatchObject({state: "output-denied"})
    })

    it("splits assistant turns on a `done` boundary into separate messages", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "message", text: "first turn"}),
            record("r2", {type: "done"}),
            record("r3", {type: "message", text: "second turn"}),
            record("r4", {type: "done"}),
        ])

        expect(messages).toHaveLength(2)
        expect(messages?.[0]).toMatchObject({
            id: "r1",
            role: "assistant",
            parts: [{type: "text", text: "first turn"}],
        })
        expect(messages?.[1]).toMatchObject({
            id: "r3",
            role: "assistant",
            parts: [{type: "text", text: "second turn"}],
        })
    })

    it("accumulates a streamed text turn from message_start/message_delta", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "message_start", id: "text-1"}),
            record("r2", {type: "message_delta", id: "text-1", delta: "hel"}),
            record("r3", {type: "message_delta", id: "text-1", delta: "lo"}),
            record("r4", {type: "done"}),
        ])

        expect(messages).toHaveLength(1)
        expect(messages?.[0].parts).toEqual([{type: "text", text: "hello"}])
    })

    it("opens a new message when the sender role changes, even mid-turn", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "message", text: "hi"}, "user"),
            record("r2", {type: "message", text: "hello back"}, "agent"),
        ])

        expect(messages).toHaveLength(2)
        expect(messages?.[0]).toMatchObject({role: "user"})
        expect(messages?.[1]).toMatchObject({role: "assistant"})
    })

    it("assembles a tool_call + tool_result pair into one settled tool part", () => {
        const messages = transcriptToMessages([
            record("r1", {
                type: "tool_call",
                id: "tool-1",
                name: "bash",
                input: {command: "ls"},
            }),
            record("r2", {type: "tool_result", id: "tool-1", output: "file.txt"}),
            record("r3", {type: "done"}),
        ])

        expect(messages).toHaveLength(1)
        expect(messages?.[0].parts).toEqual([
            {
                type: "tool-bash",
                toolCallId: "tool-1",
                state: "output-available",
                input: {command: "ls"},
                output: "file.txt",
            },
        ])
    })

    it("marks a tool call still awaiting its result as input-available", () => {
        const messages = transcriptToMessages([
            record("r1", {
                type: "tool_call",
                id: "tool-1",
                name: "search_docs",
                input: {query: "x"},
            }),
        ])

        expect(messages?.[0].parts).toEqual([
            {
                type: "tool-search_docs",
                toolCallId: "tool-1",
                state: "input-available",
                input: {query: "x"},
            },
        ])
    })

    it("marks a denied tool call as output-denied", () => {
        const messages = transcriptToMessages([
            record("r1", {type: "tool_call", id: "tool-1", name: "bash", input: {}}),
            record("r2", {type: "tool_result", id: "tool-1", denied: true}),
        ])

        expect(messages?.[0].parts[0]).toMatchObject({state: "output-denied"})
    })
})

const approvalRecords = (): SessionRecord[] => [
    record("record-call", {
        type: "tool_call",
        id: "tool-1",
        name: "bash",
        input: {command: "ls"},
    }),
    record("record-request", {
        type: "interaction_request",
        id: "approval-1",
        kind: "user_approval",
        payload: {toolCallId: "tool-1"},
    }),
]

/**
 * A resumed turn must not replay as still parked, or a reload keeps the approval dock up on a
 * turn the user already answered.
 */
describe("transcriptToMessages approval resume", () => {
    it("retires tab A's pending card on the first continuation frame without a response event", () => {
        const pendingRecords = [
            record("r-user", {type: "message", text: "run it"}, "user", "source-turn"),
            record(
                "r-call",
                {type: "tool_call", id: "tool-1", name: "bash", input: {}},
                "agent",
                "source-turn",
            ),
            record(
                "r-req",
                {
                    type: "interaction_request",
                    id: "approval-1",
                    kind: "user_approval",
                    payload: {toolCallId: "tool-1"},
                },
                "agent",
                "source-turn",
            ),
            record("r-source-done", {type: "done", stopReason: "paused"}, "agent", "source-turn"),
        ]
        const pendingParts = transcriptToMessages(pendingRecords)![1].parts as unknown as Record<
            string,
            unknown
        >[]
        expect(pendingParts).toEqual(
            expect.arrayContaining([expect.objectContaining({state: "approval-requested"})]),
        )

        const continuationRunning = transcriptToMessages([
            ...pendingRecords,
            record(
                "r-continuation-thought",
                {type: "thought", text: "approved"},
                "agent",
                "continuation-turn",
            ),
        ])!
        expect(continuationRunning.flatMap((message) => message.parts)).not.toEqual(
            expect.arrayContaining([expect.objectContaining({state: "approval-requested"})]),
        )
        expect(firstAssistantMetadata(continuationRunning)).toMatchObject({
            approvalContinuation: {
                executionId: "continuation-turn",
                state: "running",
                approvalIds: ["approval-1"],
            },
        })

        const continuationDone = transcriptToMessages([
            ...pendingRecords,
            record(
                "r-continuation-thought",
                {type: "thought", text: "approved"},
                "agent",
                "continuation-turn",
            ),
            record("r-continuation-done", {type: "done"}, "agent", "continuation-turn"),
        ])!
        expect(continuationDone.flatMap((message) => message.parts)).not.toEqual(
            expect.arrayContaining([expect.objectContaining({state: "approval-requested"})]),
        )
        expect(firstAssistantMetadata(continuationDone)).toMatchObject({
            approvalContinuation: {
                executionId: "continuation-turn",
                state: "done",
                approvalIds: ["approval-1"],
            },
        })
    })

    it("tracks a durable continuation by its own execution through running and terminal records", () => {
        const source = [
            record("r-user", {type: "message", text: "run it"}, "user", "source-turn"),
            record(
                "r-call",
                {type: "tool_call", id: "tool-1", name: "bash", input: {}},
                "agent",
                "source-turn",
            ),
            record(
                "r-req",
                {
                    type: "interaction_request",
                    id: "approval-1",
                    kind: "user_approval",
                    payload: {toolCallId: "tool-1"},
                },
                "agent",
                "source-turn",
            ),
            record("r-source-done", {type: "done", stopReason: "paused"}, "agent", "source-turn"),
        ]
        const running = [
            ...source,
            record(
                "r-continuation-thought",
                {type: "thought", text: "approved"},
                "agent",
                "continuation-turn",
            ),
            record(
                "r-response",
                {
                    type: "interaction_response",
                    id: "approval-1",
                    kind: "user_approval",
                    payload: {toolCallId: "tool-2", approved: true},
                },
                "agent",
                "continuation-turn",
            ),
        ]

        expect(firstAssistantMetadata(transcriptToMessages(running))).toMatchObject({
            paused: true,
            approvalContinuation: {
                sourceExecutionId: "source-turn",
                executionId: "continuation-turn",
                state: "running",
                approvalIds: ["approval-1"],
            },
        })

        const finished = transcriptToMessages([
            ...running,
            record(
                "r-result",
                {type: "tool_result", id: "tool-2", output: "ok"},
                "agent",
                "continuation-turn",
            ),
            record("r-continuation-done", {type: "done"}, "agent", "continuation-turn"),
        ])
        expect(firstAssistantMetadata(finished)).toMatchObject({
            recordTerminal: true,
            approvalContinuation: {
                sourceExecutionId: "source-turn",
                executionId: "continuation-turn",
                state: "done",
                approvalIds: ["approval-1"],
            },
        })
    })

    it("merges a paused turn with its resume into one message and settles the re-emitted call once", () => {
        // Real cold-replay shape (verified against records): a Write call pauses for approval, the
        // turn ends stopReason:"paused", then the resume turn RE-EMITS the same call id, settles it,
        // and finishes. Reload must match the single live turn, not a dangling "awaiting" bubble.
        const messages = transcriptToMessages([
            record("r-user", {type: "message", text: "write notes.md"}, "user"),
            record("r-thought-1", {type: "thought", text: "let me write it"}),
            record("r-call", {
                type: "tool_call",
                id: "tool-1",
                name: "Write",
                input: {path: "notes.md"},
            }),
            record("r-req", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1"},
            }),
            record("r-done-paused", {
                type: "done",
                stopReason: "paused",
                traceId: "trace-paused",
            }),
            // resume turn: re-emits the SAME call id, then settles it and finishes.
            record("r-call-reemit", {
                type: "tool_call",
                id: "tool-1",
                name: "Write",
                input: {path: "notes.md"},
            }),
            record("r-resp", {
                type: "interaction_response",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1", approved: true},
            }),
            record("r-result", {type: "tool_result", id: "tool-1", output: "written"}),
            record("r-thought-2", {type: "thought", text: "done"}),
            record("r-msg", {type: "message", text: "Done!"}),
            record("r-done", {type: "done", traceId: "trace-resume"}),
        ])

        expect(messages).not.toBeNull()
        // user + ONE merged assistant turn, not user + paused bubble + resumed bubble.
        expect(messages).toHaveLength(2)
        const assistant = messages![1]
        expect(assistant.role).toBe("assistant")

        // Exactly one Write tool part, settled to a single output-available — no duplicate.
        const toolParts = (assistant.parts as unknown as Record<string, unknown>[]).filter(
            (part) => "toolCallId" in part,
        )
        expect(toolParts).toHaveLength(1)
        expect(toolParts[0]).toMatchObject({toolCallId: "tool-1", state: "output-available"})

        // The resumed-and-completed turn is no longer flagged paused.
        expect(
            (assistant as unknown as {metadata?: {paused?: boolean}}).metadata?.paused,
        ).toBeFalsy()

        // "View full trace" on the merged turn links to the RESUME trace (where the tool ran),
        // not the paused turn's trace.
        expect((assistant as unknown as {metadata?: {traceId?: string}}).metadata?.traceId).toBe(
            "trace-resume",
        )
        // The steps before the pause keep their times in the first trace.
        expect(getMessageTraceIds(assistant)).toEqual(["trace-paused", "trace-resume"])
    })

    it("settles a resumed turn's gate even when the log has no interaction_response", () => {
        // Real shape of an approval answered on ANOTHER device (verified against `records`): the
        // paused turn carries the request, the resume turn carries only thought/usage/message/done —
        // no `interaction_response`, no re-emitted call, no `tool_result`. The gate must NOT replay
        // as pending, or the desktop reload keeps showing "Approval needed to continue".
        const messages = transcriptToMessages([
            record("r-user", {type: "message", text: "create hello.md"}, "user"),
            record("r-call", {
                type: "tool_call",
                id: "tool-1",
                name: "bash",
                input: {command: "cat > hello.md"},
            }),
            record("r-req", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {toolCallId: "tool-1"},
            }),
            record("r-done-paused", {type: "done", stopReason: "paused"}),
            record("r-thought", {type: "thought", text: "the user approved it"}),
            record("r-msg", {type: "message", text: "Created hello.md"}),
            record("r-done", {type: "done"}),
        ])

        expect(messages).toHaveLength(2)
        const assistant = messages![1]
        const parts = assistant.parts as unknown as Record<string, unknown>[]
        expect(parts.filter((part) => part.state === "approval-requested")).toEqual([])
        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "approval-responded",
            approval: {id: "approval-1"},
        })
        expect(
            (assistant as unknown as {metadata?: {paused?: boolean}}).metadata?.paused,
        ).toBeFalsy()
    })

    it("keeps a still-parked turn's gate pending (no resume records yet)", () => {
        const messages = transcriptToMessages([
            record("r-user", {type: "message", text: "create hello.md"}, "user"),
            ...approvalRecords(),
            record("r-done-paused", {type: "done", stopReason: "paused"}),
        ])

        const parts = messages![1].parts as unknown as Record<string, unknown>[]
        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "approval-requested",
        })
    })

    it("settles a gate with no saved row once a later user turn ran", () => {
        // Production shape: the runner lost the gate's row during an API restart, the paused run
        // expired, and the person sent a new message that ran to the end. Nothing cancels a gate
        // that has no row, so it stayed docked above the composer.
        const lostGate = [
            record("r-user", {type: "message", text: "create hello.md"}, "user"),
            ...approvalRecords(),
            record("r-done-paused", {type: "done", stopReason: "paused"}),
            record("r-user-2", {type: "message", text: "try again"}, "user"),
            record("r-msg", {type: "message", text: "Done."}),
            record("r-done", {type: "done"}),
        ]
        const otherRow: SessionInteractionRowState = {
            token: "other-gate",
            status: "responded",
            kind: "client_tool",
        }

        const lost = transcriptToMessages(lostGate, {
            interactionRowStates: new Map([[otherRow.token, otherRow]]),
        })!
        expect(
            (lost[1].parts as unknown as Record<string, unknown>[]).find(
                (part) => part.toolCallId === "tool-1",
            ),
        ).toMatchObject({state: "output-denied"})
        expect(getPendingApprovals(lost)).toEqual([])

        // A gate whose row is still pending is not lost: it keeps waiting for its answer.
        const pendingRow: SessionInteractionRowState = {
            token: "approval-1",
            status: "pending",
            kind: "user_approval",
        }
        const kept = transcriptToMessages(lostGate, {
            interactionRowStates: new Map([[pendingRow.token, pendingRow]]),
        })!
        expect(getPendingApprovals(kept).map((gate) => gate.approvalId)).toEqual(["approval-1"])

        // A session whose only gate was lost has no rows at all, and that gate leaves the dock too.
        const noRows = transcriptToMessages(lostGate, {interactionRowStates: new Map()})!
        expect(getPendingApprovals(noRows)).toEqual([])
    })

    it("leaves a denied call denied across the pause boundary", () => {
        const messages = transcriptToMessages([
            record("r-user", {type: "message", text: "create hello.md"}, "user"),
            ...approvalRecords(),
            record("r-done-paused", {type: "done", stopReason: "paused"}),
            record("r-result-denied", {type: "tool_result", id: "tool-1", denied: true}),
            record("r-msg", {type: "message", text: "Okay, skipping it."}),
            record("r-done", {type: "done"}),
        ])

        const parts = messages![1].parts as unknown as Record<string, unknown>[]
        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "output-denied",
        })
    })
})

/**
 * Cold approval resume: the harness re-raises the approved call under a NEW toolCallId, so the
 * response's `toolCallId` no longer matches the gated part. Only the interaction id still does.
 */
describe("transcriptToMessages cold approval resume (re-raised tool call id)", () => {
    const pausedTurn = (): SessionRecord[] => [
        record("r-user", {type: "message", text: "delete the file"}, "user"),
        record("r-call-old", {
            type: "tool_call",
            id: "tool-old",
            name: "bash",
            input: {command: "rm x"},
        }),
        record("r-req", {
            type: "interaction_request",
            id: "approval-1",
            kind: "user_approval",
            payload: {toolCallId: "tool-old"},
        }),
        record("r-done-paused", {type: "done", stopReason: "paused"}),
        record("r-call-new", {
            type: "tool_call",
            id: "tool-new",
            name: "bash",
            input: {command: "rm x"},
        }),
    ]

    const response = (approved: boolean): SessionRecord =>
        record("r-resp", {
            type: "interaction_response",
            id: "approval-1",
            kind: "user_approval",
            payload: {toolCallId: "tool-new", approved},
        })

    const errorResult = (): SessionRecord =>
        record("r-result", {
            type: "tool_result",
            id: "tool-new",
            output: "boom",
            isError: true,
        })

    const toolParts = (records: SessionRecord[]): Record<string, unknown>[] => {
        const messages = transcriptToMessages(records)
        expect(messages).not.toBeNull()
        return (messages ?? [])
            .flatMap((message) => message.parts as unknown as Record<string, unknown>[])
            .filter((part) => "toolCallId" in part)
    }

    it("settles the gated part when the response arrives before the re-raised result", () => {
        const parts = toolParts([
            ...pausedTurn(),
            response(true),
            errorResult(),
            record("r-done", {type: "done"}),
        ])

        expect(parts).toHaveLength(1)
        expect(parts[0]).toMatchObject({
            toolCallId: "tool-new",
            state: "output-error",
            errorText: "boom",
            approval: {id: "approval-1", approved: true},
        })
        expect(parts.filter((part) => part.state === "approval-requested")).toEqual([])
    })

    it("settles the gated part when the re-raised result arrives before the response", () => {
        const parts = toolParts([
            ...pausedTurn(),
            errorResult(),
            response(true),
            record("r-done", {type: "done"}),
        ])

        expect(parts).toHaveLength(1)
        expect(parts[0]).toMatchObject({
            toolCallId: "tool-new",
            state: "output-error",
            errorText: "boom",
            approval: {id: "approval-1", approved: true},
        })
        expect(parts.filter((part) => part.state === "approval-requested")).toEqual([])
    })

    it("resolves a denied re-raised call to output-denied", () => {
        const parts = toolParts([
            ...pausedTurn(),
            response(false),
            record("r-result", {type: "tool_result", id: "tool-new", denied: true}),
            record("r-done", {type: "done"}),
        ])

        expect(parts).toHaveLength(1)
        expect(parts[0]).toMatchObject({
            state: "output-denied",
            approval: {id: "approval-1", approved: false},
        })
        expect(parts.filter((part) => part.state === "approval-requested")).toEqual([])
    })
})

/** Parity with the OSS original: a parked client tool replays with its `data-render` sibling, the
 * only thing the client-tool registry can dispatch on. Without it a reload settles the call as
 * "not handled by this client" instead of showing the widget. */
describe("transcriptToMessages parked client tool", () => {
    const toolCallId = "call_1|fc_1"
    const input = {message: "Which repository?", requestedSchema: {type: "object", properties: {}}}
    const clientToolRequest = (payload: Record<string, unknown> = {}): SessionRecord =>
        record("r-interaction", {
            type: "interaction_request",
            id: toolCallId,
            kind: "client_tool",
            payload: {
                toolCallId,
                toolName: "request_input",
                input,
                render: {kind: "elicitation"},
                ...payload,
            },
        })

    it("replays the render hint as a sibling data part", () => {
        const parts = (transcriptToMessages([
            record("r-call", {type: "tool_call", id: toolCallId, name: "request_input", input}),
            clientToolRequest(),
            record("r-done", {type: "done", stopReason: "paused"}),
        ])?.[0].parts ?? []) as unknown as Record<string, unknown>[]

        expect(parts[0]).toMatchObject({
            type: "tool-request_input",
            toolCallId,
            state: "input-available",
        })
        expect(parts.find((p) => p.type === "data-render")?.data).toEqual({
            toolCallId,
            render: {kind: "elicitation"},
        })
    })

    it("synthesizes the tool part when the runner parked without surfacing the call", () => {
        const parts = (transcriptToMessages([clientToolRequest()])?.[0].parts ??
            []) as unknown as Record<string, unknown>[]

        expect(parts[0]).toMatchObject({
            type: "tool-request_input",
            toolCallId,
            state: "input-available",
            input,
        })
    })

    it("refreshes a drifted tool call with the interaction's canonical name and input", () => {
        const parts = (transcriptToMessages([
            record("r-call", {
                type: "tool_call",
                id: toolCallId,
                name: "__ag__request_input",
                input: {message: "stale"},
            }),
            clientToolRequest(),
        ])?.[0].parts ?? []) as unknown as Record<string, unknown>[]

        expect(parts[0]).toMatchObject({
            type: "tool-request_input",
            toolCallId,
            input,
        })
    })

    it("emits no render part when the interaction carries no hint", () => {
        const parts = (transcriptToMessages([clientToolRequest({render: undefined})])?.[0].parts ??
            []) as unknown as Record<string, unknown>[]

        expect(parts.some((p) => p.type === "data-render")).toBe(false)
    })

    it("leaves a settled client tool settled (a later tool_result still wins)", () => {
        const parts = (transcriptToMessages([
            clientToolRequest(),
            record("r-result", {
                type: "tool_result",
                id: toolCallId,
                output: {action: "accept", content: {repository: "octocat/Hello-World"}},
            }),
        ])?.[0].parts ?? []) as unknown as Record<string, unknown>[]

        expect(parts[0]).toMatchObject({type: "tool-request_input", state: "output-available"})
    })
})

describe("transcriptToMessages interaction-row precedence", () => {
    const elicitationToolCallId = "call_1|fc_1"
    const elicitationInput = {
        message: "Which repository?",
        requestedSchema: {type: "object", properties: {}},
    }
    const elicitationRequest = (): SessionRecord =>
        record("r-interaction", {
            type: "interaction_request",
            id: elicitationToolCallId,
            kind: "client_tool",
            payload: {
                toolCallId: elicitationToolCallId,
                toolName: "request_input",
                input: elicitationInput,
                render: {kind: "elicitation"},
            },
        })

    const connectToolCallId = "call_2|fc_2"
    const connectInput = {mode: "oauth", slug: "telegram", integration: "telegram"}
    const connectRequest = (): SessionRecord =>
        record("r-interaction", {
            type: "interaction_request",
            id: connectToolCallId,
            kind: "client_tool",
            payload: {
                toolCallId: connectToolCallId,
                toolName: "request_connection",
                input: connectInput,
                render: {kind: "connect"},
            },
        })

    const rowState = (
        token: string,
        overrides: Partial<SessionInteractionRowState> = {},
    ): SessionInteractionRowState => ({
        token,
        status: "cancelled",
        kind: "client_tool",
        ...overrides,
    })
    const rowStates = (...rows: SessionInteractionRowState[]): SessionInteractionRowStates =>
        new Map(rows.map((row) => [row.token, row]))
    const toolParts = (
        records: SessionRecord[],
        interactionRowStates?: SessionInteractionRowStates,
    ): Record<string, unknown>[] =>
        (
            (transcriptToMessages(records, {interactionRowStates})?.[0].parts ??
                []) as unknown as Record<string, unknown>[]
        ).filter((part) => typeof part.toolCallId === "string")

    it("keeps a recorded tool result ahead of row state", () => {
        const output = {action: "accept", content: {repository: "octocat/Hello-World"}}
        const parts = toolParts(
            [
                elicitationRequest(),
                record("r-result", {
                    type: "tool_result",
                    id: elicitationToolCallId,
                    output,
                }),
            ],
            rowStates(
                rowState(elicitationToolCallId, {
                    status: "responded",
                    resolution: {outcome: "error", error: "stale error"},
                }),
            ),
        )

        expect(parts[0]).toMatchObject({state: "output-available", output})
    })

    it("renders a completed saved resolution", () => {
        const output = {action: "accept", content: {repository: "octocat/Hello-World"}}
        const parts = toolParts(
            [elicitationRequest()],
            rowStates(
                rowState(elicitationToolCallId, {
                    status: "responded",
                    resolution: {
                        tool_call_id: elicitationToolCallId,
                        tool_name: "request_input",
                        outcome: "completed",
                        output,
                    },
                }),
            ),
        )

        expect(parts[0]).toMatchObject({state: "output-available", output})
    })

    it("uses neutral output when a completed resolution has no object output", () => {
        const parts = toolParts(
            [elicitationRequest()],
            rowStates(
                rowState(elicitationToolCallId, {
                    status: "responded",
                    resolution: {outcome: "completed", output: "invalid"},
                }),
            ),
        )

        expect(parts[0]).toMatchObject({
            state: "output-available",
            output: CLIENT_TOOL_INTERACTION_ENDED_OUTPUT,
        })
    })

    it("renders an error saved resolution", () => {
        const parts = toolParts(
            [connectRequest()],
            rowStates(
                rowState(connectToolCallId, {
                    status: "responded",
                    resolution: {
                        tool_call_id: connectToolCallId,
                        tool_name: "request_connection",
                        outcome: "error",
                        error: "OAuth popup failed",
                    },
                }),
            ),
        )

        expect(parts[0]).toMatchObject({state: "output-error", errorText: "OAuth popup failed"})
    })

    it("renders neutral output for terminal rows without saved answers", () => {
        const parts = toolParts(
            [elicitationRequest(), connectRequest()],
            rowStates(rowState(elicitationToolCallId), rowState(connectToolCallId)),
        )
        const elicitation = parts.find((part) => part.toolCallId === elicitationToolCallId)
        const connect = parts.find((part) => part.toolCallId === connectToolCallId)

        expect(elicitation).toMatchObject({
            state: "output-available",
            output: CLIENT_TOOL_INTERACTION_ENDED_OUTPUT,
        })
        expect(connect).toMatchObject({
            state: "output-available",
            output: CLIENT_TOOL_INTERACTION_ENDED_OUTPUT,
        })
        expect(elicitation?.output).not.toEqual({action: "cancel"})
        expect(connect?.output).not.toEqual({connected: false, reason: "cancelled"})
    })

    it("leaves a pending row live", () => {
        const parts = toolParts(
            [elicitationRequest()],
            rowStates(rowState(elicitationToolCallId, {status: "pending"})),
        )

        expect(parts[0]).toMatchObject({state: "input-available"})
    })

    it("joins through a stamped tool-call id before the row token", () => {
        const output = {connected: true, integration: "telegram"}
        const parts = toolParts(
            [connectRequest()],
            rowStates(
                rowState("interaction-token", {
                    status: "responded",
                    toolCallId: connectToolCallId,
                    resolution: {outcome: "completed", output},
                }),
            ),
        )

        expect(parts[0]).toMatchObject({state: "output-available", output})
    })

    it("joins legacy rows through token equality", () => {
        const parts = toolParts(
            [elicitationRequest()],
            rowStates(rowState(elicitationToolCallId, {kind: "user_input", status: "resolved"})),
        )

        expect(parts[0]).toMatchObject({
            state: "output-available",
            output: CLIENT_TOOL_INTERACTION_ENDED_OUTPUT,
        })
    })

    it("never settles a client-tool part from a user-approval row", () => {
        const parts = toolParts(
            [connectRequest()],
            rowStates(rowState(connectToolCallId, {kind: "user_approval", status: "cancelled"})),
        )

        expect(parts[0]).toMatchObject({state: "input-available"})
    })

    // The gate is on a turn that never resumed, so no other pass settles it. Left
    // `approval-requested`, the whole-chat queue scan holds every typed message behind a gate
    // whose turn is long dead (review round 1, finding 2).
    const abandonedApprovalRecords = (): SessionRecord[] => [
        record("r-user-1", {type: "message", text: "delete the file"}, "user"),
        record("r-call", {
            type: "tool_call",
            id: "tool-1",
            name: "bash",
            input: {command: "rm notes.md"},
        }),
        record("r-req", {
            type: "interaction_request",
            id: "approval-1",
            kind: "user_approval",
            payload: {toolCallId: "tool-1"},
        }),
        record("r-done-paused", {type: "done", stopReason: "paused"}),
        record("r-user-2", {type: "message", text: "never mind, just say hi"}, "user"),
        record("r-msg", {type: "message", text: "hi"}),
        record("r-done", {type: "done"}),
    ]
    const allParts = (
        records: SessionRecord[],
        interactionRowStates?: SessionInteractionRowStates,
    ): Record<string, unknown>[] =>
        (transcriptToMessages(records, {interactionRowStates}) ?? []).flatMap(
            (message) => message.parts as unknown as Record<string, unknown>[],
        )

    it("leaves an abandoned approval gate pending when no row says otherwise", () => {
        const parts = allParts(abandonedApprovalRecords())

        expect(parts.some((part) => part.state === "approval-requested")).toBe(true)
    })

    it("settles an abandoned approval gate from its swept row", () => {
        const parts = allParts(
            abandonedApprovalRecords(),
            rowStates(rowState("approval-1", {kind: "user_approval", status: "cancelled"})),
        )

        expect(parts.some((part) => part.state === "approval-requested")).toBe(false)
        // Denied, not approved: the sweep proves only that the gate died unanswered, and the
        // gated tool never ran.
        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "output-denied",
        })
    })

    it("replays an answered approval row with its verdict", () => {
        const parts = allParts(
            abandonedApprovalRecords(),
            rowStates(
                rowState("approval-1", {
                    kind: "user_approval",
                    status: "resolved",
                    resolution: {verdict: "denied", tool_call_id: "tool-1"},
                }),
            ),
        )

        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "approval-responded",
            approval: {id: "approval-1", approved: false},
        })
    })

    // The gate is answered and the SAME turn resumes, with no user message between — the shape
    // every real gateway approval has now that a park stream finishes cleanly and the run continues.
    const resumedApprovalRecords = (): SessionRecord[] => [
        record("r-user-1", {type: "message", text: "draft the email"}, "user"),
        record("r-call", {
            type: "tool_call",
            id: "tool-1",
            name: "run_tool",
            input: {integration: "gmail", tool: "CREATE_EMAIL_DRAFT"},
        }),
        record("r-req", {
            type: "interaction_request",
            id: "approval-1",
            kind: "user_approval",
            payload: {toolCallId: "tool-1"},
        }),
        record("r-done-paused", {type: "done", stopReason: "paused"}),
        record("r-msg", {type: "message", text: "I did not send it."}),
        record("r-done", {type: "done"}),
    ]

    it("replays a DENIED gate on a resumed turn as denied", () => {
        // The resumed-turn sweep knows only THAT the gate was answered. Running before the rows, it
        // consumed `approval-requested`, the row's verdict was skipped, and the card claimed the
        // user had approved a tool they refused.
        const parts = allParts(
            resumedApprovalRecords(),
            rowStates(
                rowState("approval-1", {
                    kind: "user_approval",
                    status: "resolved",
                    resolution: {verdict: "denied", tool_call_id: "tool-1"},
                }),
            ),
        )

        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "approval-responded",
            approval: {id: "approval-1", approved: false},
        })
    })

    it("still settles a resumed turn's gate when no row carries a verdict", () => {
        // The sweep's own job, unchanged: a resumed gate must not replay as still awaiting the user.
        const messages = transcriptToMessages(resumedApprovalRecords()) ?? []
        const parts = messages.flatMap(
            (message) => message.parts as unknown as Record<string, unknown>[],
        )

        expect(parts.some((part) => part.state === "approval-requested")).toBe(false)
        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "approval-responded",
        })
        expect(messages.at(-1)?.metadata).toMatchObject({recordTerminal: true})
    })

    it("keeps an answered approval row's approved verdict", () => {
        const parts = allParts(
            abandonedApprovalRecords(),
            rowStates(
                rowState("approval-1", {
                    kind: "user_approval",
                    status: "resolved",
                    resolution: {verdict: "approved", tool_call_id: "tool-1"},
                }),
            ),
        )

        expect(parts.find((part) => part.toolCallId === "tool-1")).toMatchObject({
            state: "approval-responded",
            approval: {id: "approval-1", approved: true},
        })
    })

    it("replays the observer tab sequence from pending record to pushed resolution", () => {
        const live = transcriptToMessages(abandonedApprovalRecords()) ?? []
        const pushed = interactionStatesFromWatchEvent(
            JSON.stringify({
                type: "interaction",
                session_id: "session-1",
                status: "resolved",
                interactions: [
                    {
                        id: "interaction-row-1",
                        session_id: "session-1",
                        turn_id: "turn-1",
                        token: "approval-1",
                        kind: "user_approval",
                        status: "responded",
                        data: {
                            request: {tool_call_id: "tool-1"},
                            resolution: {verdict: "approved", tool_call_id: "tool-1"},
                        },
                    },
                ],
            }),
            "session-1",
        )
        const reconciled = reconcileInteractionRowStates(live, pushed)

        expect(
            reconciled
                .flatMap((message) => message.parts)
                .find((part) => ("toolCallId" in part ? part.toolCallId === "tool-1" : false)),
        ).toMatchObject({state: "approval-responded", approval: {approved: true}})
        expect(
            live
                .flatMap((message) => message.parts)
                .find((part) => ("toolCallId" in part ? part.toolCallId === "tool-1" : false)),
        ).toMatchObject({state: "approval-requested"})
    })

    it("preserves record-only replay when row states are omitted", () => {
        expect(toolParts([elicitationRequest()])[0]).toMatchObject({state: "input-available"})
    })
})

/**
 * Golden replay of a REAL pre-fix session (live QA, 2026-08-10): dev stack session
 * `0b6a8c44-a975-4431-90e7-adbcab87c8e8`, whose single interaction row is
 * `client_tool` / `request_input` / `cancelled` with no resolution and no
 * `data.request.tool_call_id`. Its 44 records are the fixture, structurally untouched — only long
 * unrelated `read`/`ls` payloads are elided, never the form's own records.
 *
 * The shape that makes it interesting: the form's turn ends `done{stopReason:"paused"}` and the
 * NEXT turn starts with no user message between, so the two fold into one `resumed` draft. The
 * resumed-draft pass settles approval gates only, so nothing but the row can settle this card.
 */
describe("golden: an abandoned form card from a real pre-fix session", () => {
    const FORM_TOOL_CALL_ID =
        "call_Dd5g7Xd92RxD0l0TV55ul07V|fc_0b9b71f5a8fc3f56016a79dcd4ea7081a09d6aedfee011e1a6"
    const goldenRecords = abandonedFormSession as unknown as SessionRecord[]
    const formPart = (interactionRowStates?: SessionInteractionRowStates) =>
        (transcriptToMessages(goldenRecords, {interactionRowStates}) ?? [])
            .flatMap((message) => message.parts as unknown as Record<string, unknown>[])
            .find((part) => part.toolCallId === FORM_TOOL_CALL_ID)

    it("replays the form live when no row state is available", () => {
        expect(formPart()).toMatchObject({type: "tool-request_input", state: "input-available"})
    })

    it("settles the form to the neutral ended state from its cancelled row", () => {
        const part = formPart(
            new Map([
                [
                    FORM_TOOL_CALL_ID,
                    {token: FORM_TOOL_CALL_ID, status: "cancelled", kind: "client_tool"},
                ],
            ]) as SessionInteractionRowStates,
        )

        expect(part).toMatchObject({
            state: "output-available",
            output: CLIENT_TOOL_INTERACTION_ENDED_OUTPUT,
        })
        // Never the pre-fix guesses that made an answered form read as dismissed.
        expect(part?.output).not.toEqual({action: "cancel"})
    })
})

/**
 * The durable `tool_call` record wraps the model's arguments in an MCP envelope
 * (`{tool, server, arguments}`), while the live stream emits the bare ACP `rawInput`. Replay has to
 * hand the cards that same bare shape or a call that rendered a friendly card live comes back as
 * raw JSON on reload. Payload trimmed from real session `3d99d178-b76b-4eb7-a9e9-ad43295ee2b8`.
 */
describe("transcriptToMessages tool input unwrapping", () => {
    const bareArguments = {
        description: "تكوين الوكيل لإرسال قصيدة عربية يومية عبر تيليغرام.",
        workflow_revision: {
            delta: {
                operations: [
                    {
                        value: {
                            name: "telegram_send_message",
                            type: "gateway",
                            action: "SEND_MESSAGE",
                            provider: "composio",
                            connection: "telegram-main",
                            integration: "telegram",
                        },
                        target: ["parameters", "agent", "tools"],
                        operation: "add_item",
                    },
                ],
            },
            base_revision_id: "019fefed-a8a0-7720-bbe6-85b60d5b2ace",
        },
    }
    const wrappedInput = {tool: "commit_revision", server: "agenta-tools", arguments: bareArguments}

    const toolPart = (records: SessionRecord[]): Record<string, unknown> => {
        const messages = transcriptToMessages(records)
        expect(messages).not.toBeNull()
        return (messages?.[0].parts ?? [])[0] as unknown as Record<string, unknown>
    }

    const toolCall = (id: string, input: unknown): SessionRecord =>
        record(id, {
            type: "tool_call",
            id: "tool-1",
            name: "mcp.agenta-tools.commit_revision",
            input,
        })

    it("unwraps the envelope so the card reads `workflow_revision` at the top level", () => {
        const part = toolPart([toolCall("record-call", wrappedInput)])

        expect(part.input).toEqual(bareArguments)
        expect(part.input).toHaveProperty("workflow_revision")
        expect(part.input).not.toHaveProperty("arguments")
    })

    it("unwraps a resume's re-emitted call, which updates the kept part in place", () => {
        const part = toolPart([
            toolCall("record-call", wrappedInput),
            toolCall("record-resume-call", wrappedInput),
        ])

        expect(part.input).toEqual(bareArguments)
    })

    it("unwraps the envelope on a part built from an interaction_request", () => {
        const part = toolPart([
            record("record-request", {
                type: "interaction_request",
                id: "approval-1",
                kind: "user_approval",
                payload: {
                    toolCallId: "tool-1",
                    toolCall: {
                        kind: "execute",
                        toolCallId: "tool-1",
                        resolvedName: "commit_revision",
                        rawInput: wrappedInput,
                    },
                },
            }),
        ])

        expect(part.state).toBe("approval-requested")
        expect(part.input).toEqual(bareArguments)
    })

    it("passes an already-bare input through unchanged", () => {
        expect(toolPart([toolCall("record-call", bareArguments)]).input).toEqual(bareArguments)
    })

    it("leaves a real `arguments` field alone when a sibling is not an envelope key", () => {
        const realInput = {arguments: {"--json": true}, workflow_revision: {message: "keep me"}}

        expect(toolPart([toolCall("record-call", realInput)]).input).toEqual(realInput)
    })

    it("leaves a lone `arguments` field alone — nothing proves it is an envelope", () => {
        const realInput = {arguments: {"--json": true}}

        expect(toolPart([toolCall("record-call", realInput)]).input).toEqual(realInput)
    })
})

/** Parity with the OSS original: the durable record keeps codex-acp's `{tool, server, arguments}`
 * wrapper while the live stream hands the FE the bare ACP `rawInput`. Unwrap it, but only when
 * every sibling of `arguments` is a string-valued envelope key. */
describe("transcriptToMessages MCP argument wrapper", () => {
    const bareArgs = {description: "commit it", workflow_revision: {base_revision_id: "rev-1"}}
    const inputOf = (input: unknown): unknown => {
        const parts = (transcriptToMessages([
            record("r-call", {
                type: "tool_call",
                id: "exec-1",
                name: "mcp.agenta-tools.commit_revision",
                input,
            }),
        ])?.[0].parts ?? []) as unknown as Record<string, unknown>[]
        return parts[0]?.input
    }

    it("unwraps the wrapper so a replayed call matches the live part", () => {
        expect(
            inputOf({tool: "commit_revision", server: "agenta-tools", arguments: bareArgs}),
        ).toEqual(bareArgs)
    })

    it("leaves a real input that merely HAS an arguments field untouched", () => {
        expect(inputOf({arguments: {a: 1}, timeout: 30})).toEqual({arguments: {a: 1}, timeout: 30})
    })

    it("leaves a lookalike whose envelope key is not a string untouched", () => {
        expect(inputOf({tool: "x", server: 42, arguments: {a: 1}})).toEqual({
            tool: "x",
            server: 42,
            arguments: {a: 1},
        })
    })
})

/** The durable `error` event carries the failure class (`protocol.ts` `error.code`); replay must
 * keep it or a reload loses the callout's action. */
describe("transcriptToMessages run-error code", () => {
    const runErrorOf = (payload: Record<string, unknown>): unknown =>
        (
            transcriptToMessages([record("r-error", payload)])?.[0].metadata as
                | Record<string, unknown>
                | undefined
        )?.runError

    it("replays the code next to the message", () => {
        expect(
            runErrorOf({type: "error", message: "boom", code: "starter_credits_exhausted"}),
        ).toEqual({message: "boom", code: "starter_credits_exhausted"})
    })

    it("omits the code when an older runner sends none", () => {
        expect(runErrorOf({type: "error", message: "boom"})).toEqual({message: "boom"})
    })
})

describe("transcriptToMessages user-Stop terminal record", () => {
    // A cancelled terminal closes its turn without swallowing the next one.
    it("closes a stopped turn like a completed one", () => {
        const messages = transcriptToMessages([
            record("r-user", {type: "message", text: "run something long"}, "user"),
            record("r-msg", {type: "message", text: "starting"}),
            record("r-done-cancelled", {type: "done", stopReason: "cancelled"}),
            record("r-user-2", {type: "message", text: "what was the codeword"}, "user"),
            record("r-msg-2", {type: "message", text: "MANGO"}),
            record("r-done", {type: "done"}),
        ])

        // Four bubbles: a stopped turn must not swallow the next one the way a pause does.
        expect(messages).toHaveLength(4)
        expect(messages![1].parts).toMatchObject([{type: "text", text: "starting"}])
        expect(messages![3].parts).toMatchObject([{type: "text", text: "MANGO"}])
    })

    it("does not mark a stopped turn as paused", () => {
        const messages = transcriptToMessages([
            record("r-user", {type: "message", text: "run something long"}, "user"),
            record("r-msg", {type: "message", text: "starting"}),
            record("r-done-cancelled", {type: "done", stopReason: "cancelled"}),
        ])

        expect(
            (messages![1] as unknown as {metadata?: {paused?: boolean}}).metadata?.paused,
        ).toBeFalsy()
    })
})

describe("transcriptToMessages turn ids", () => {
    it("stamps the record's turn id on a user row so a client can recognise its own send", () => {
        // The invoke response's acceptance frame carries this same id, which is how a pending-send
        // echo tells its own saved row from another tab's.
        const messages = transcriptToMessages(
            [
                record("r1", {type: "message", text: "hello"}, "user", "turn-1"),
                record("r2", {type: "message", text: "hi back"}, "agent", "turn-1"),
            ],
            {},
        )
        const userRow = messages?.find((message) => message.role === "user")
        expect((userRow?.metadata as {turnId?: string} | undefined)?.turnId).toBe("turn-1")
    })

    it("leaves assistant rows without one, so latestTurnId keeps its Stop semantics", () => {
        const messages = transcriptToMessages(
            [record("r1", {type: "message", text: "hi back"}, "agent", "turn-1")],
            {},
        )
        const assistantRow = messages?.find((message) => message.role === "assistant")
        expect((assistantRow?.metadata as {turnId?: string} | undefined)?.turnId).toBeUndefined()
    })

    it("omits the turn id when the record carries none", () => {
        const messages = transcriptToMessages(
            [record("r1", {type: "message", text: "hello"}, "user", null)],
            {},
        )
        const userRow = messages?.find((message) => message.role === "user")
        expect((userRow?.metadata as {turnId?: string} | undefined)?.turnId).toBeUndefined()
    })
})

describe("transcriptToMessages MCP server notices", () => {
    /**
     * The durable row a disconnected OAuth MCP connection produces, captured verbatim from
     * `POST /sessions/records/query` on a live run (endpoint id and slug replaced). The runner
     * probes the handshake, the gateway refuses it 409 with the remedy attached, and the backend
     * persists the notice under `record_type: "mcp_server_failed"`.
     */
    const MCP_FAILED_PAYLOAD = {
        type: "mcp_server_failed",
        serverName: "mock-mcp",
        reasonCode: "handshake_http_error",
        status: 409,
        message: "MCP server mock-mcp failed to connect: 409",
        detail: {
            code: "auth_required",
            message: "Authorization required for custom/mock-mcp-slug",
            retryable: false,
            details: {
                cause: "auth_required",
                requirement: {
                    target: "custom/mock-mcp-slug",
                    state: "needs_auth",
                    connect: {
                        endpoint: "/gateways/mcps/endpoints/endpoint-1/connect",
                        body: {},
                    },
                },
            },
        },
    }

    /** The settings row this project holds for that server, as the card looks it up. */
    const CONNECTED_ROW = {
        id: "endpoint-1",
        slug: "mock-mcp-slug",
        name: "Mock MCP",
        namespace: "custom",
        auth_mode: "oauth",
        data: {route: {base_url: "https://mcp.mock.test"}},
    } as unknown as MCPEndpoint

    it("replays the notice as the same data part the live stream emits", () => {
        // The live egress projects the identical runner event through a field allow-list
        // (`_mcp_server_failed_part`). Replay has to produce the same payload, because the
        // reader on the other side is one function for both paths (`readMcpServerNotice`).
        const messages = transcriptToMessages([record("r1", MCP_FAILED_PAYLOAD)], {})
        const parts = messages![0].parts as unknown as Record<string, unknown>[]
        const notice = parts.find((part) => part.type === "data-mcp-server-failed")
        expect(notice).toEqual({
            type: "data-mcp-server-failed",
            data: {
                serverName: "mock-mcp",
                reasonCode: "handshake_http_error",
                status: 409,
                message: "MCP server mock-mcp failed to connect: 409",
                detail: MCP_FAILED_PAYLOAD.detail,
            },
        })
    })

    it("keeps what the reader acts on: the connection, and that it needs authorizing", () => {
        // The replayed notice has to carry enough to offer Connect. That is the SLUG and the
        // authorization state, not the endpoint id the refusal also happens to carry: the card
        // resolves the row from the slug through `findCustomMcpEndpoint`, so an id read straight
        // off the wire was never the thing the affordance depends on (D86). The affordance
        // itself is asserted end to end in `mcpNoticeReplayAction.render.test.tsx`.
        const messages = transcriptToMessages([record("r1", MCP_FAILED_PAYLOAD)], {})
        const parts = messages![0].parts as unknown as Record<string, unknown>[]
        const notice = readMcpServerNotice(
            (parts.find((part) => part.type === "data-mcp-server-failed") as {data?: unknown}).data,
        )
        expect(notice?.needsAuthorization).toBe(true)
        expect(notice?.slug).toBe("mock-mcp-slug")
        expect(findCustomMcpEndpoint([CONNECTED_ROW], notice?.slug ?? undefined)?.id).toBe(
            "endpoint-1",
        )
    })

    it("replaces the harness's 'No such tool available' card rather than sitting beside it", () => {
        // The whole point of replaying the notice: the tool error and the notice describe one
        // event, and the harness's wording is the one that says nothing about authorization.
        const messages = transcriptToMessages(
            [
                record("r1", MCP_FAILED_PAYLOAD),
                record("r2", {
                    type: "tool_call",
                    id: "tool-1",
                    name: "mcp__mock-mcp__echo",
                    input: {marker: "m"},
                }),
                record("r3", {
                    type: "tool_result",
                    id: "tool-1",
                    output: "Error: No such tool available: mcp__mock-mcp__echo",
                    isError: true,
                }),
            ],
            {},
        )
        const parts = messages![0].parts as unknown as UIMessage["parts"]
        const items = buildTurnRenderItems(parts, {
            executed: executedToolIdentities(parts),
            isClientToolPart: () => false,
        })
        expect(items.map((item) => item.kind)).toEqual(["mcpNotice"])
    })

    it("ignores a record with no server name, which names nothing to reconnect", () => {
        const messages = transcriptToMessages(
            [record("r1", {type: "mcp_server_failed", status: 409})],
            {},
        )
        const parts = (messages ?? []).flatMap(
            (message) => message.parts as unknown as Record<string, unknown>[],
        )
        expect(parts.some((part) => part.type === "data-mcp-server-failed")).toBeFalsy()
    })
})

it.each([undefined, null, "Visible", ""])("preserves display override %j on replay", (display) => {
    const messages = transcriptToMessages([
        record(
            "display",
            {
                type: "message",
                text: "Visible plus setup fact cobalt",
                ...(display !== undefined ? {display_content: display} : {}),
            },
            "user",
            "execution-display",
        ),
    ])!
    expect(messages[0].parts).toEqual([{type: "text", text: "Visible plus setup fact cobalt"}])
    expect((messages[0].metadata as Record<string, unknown>).display_content).toBe(display)
    expect((messages[0].metadata as Record<string, unknown>).turnId).toBe("execution-display")
})

describe("attachmentContentUrl", () => {
    const store = getDefaultStore()
    const initialProjectId = store.get(projectIdAtom)

    afterEach(() => store.set(projectIdAtom, initialProjectId))

    it.each(["project-other", null])(
        "keeps replay attachment URLs in the record project when the active project is %s",
        (activeProjectId) => {
            const rows = [
                record(
                    "r-file",
                    {
                        type: "message",
                        text: "Attached",
                        attachments: [
                            {attachmentId: "att-1", mediaType: "image/png", filename: "image.png"},
                        ],
                    },
                    "user",
                ),
            ]
            store.set(projectIdAtom, activeProjectId)
            const messages = transcriptToMessages(rows)
            const file = messages?.[0].parts.find((part) => part.type === "file")
            expect(file?.type).toBe("file")
            if (file?.type !== "file") throw new Error("Missing attachment")
            const url = new URL(file.url)
            expect(url.searchParams.get("project_id")).toBe("project-1")
            expect(url.searchParams.get("session_id")).toBe("session-1")
        },
    )

    it("uses an explicit project instead of the active project", () => {
        store.set(projectIdAtom, "project-other")
        const url = new URL(attachmentContentUrl("session-1", "att-1", "project-1"))
        expect(url.searchParams.get("project_id")).toBe("project-1")
    })

    it("does not replace an explicit null project with the active project", () => {
        store.set(projectIdAtom, "project-other")
        const url = new URL(attachmentContentUrl("session-1", "att-1", null))
        expect(url.searchParams.has("project_id")).toBe(false)
    })

    it("scopes the content URL to the active project", () => {
        store.set(projectIdAtom, "project-xyz")
        const url = new URL(attachmentContentUrl("session-1", "att-1"))
        expect(url.pathname).toMatch(/\/sessions\/attachments\/att-1\/content$/)
        expect(url.searchParams.get("session_id")).toBe("session-1")
        expect(url.searchParams.get("project_id")).toBe("project-xyz")
    })

    it("omits project_id when no project is active", () => {
        store.set(projectIdAtom, null)
        const url = new URL(attachmentContentUrl("session-1", "att-1"))
        expect(url.searchParams.get("session_id")).toBe("session-1")
        expect(url.searchParams.has("project_id")).toBe(false)
    })
})

describe("transcriptToMessages tool results stored before their calls", () => {
    // Two record writers can commit concurrently, so the durable log can hold a tool_result ahead
    // of its tool_call. Replay must still settle the step instead of showing it as running.
    const toolParts = (messages: UIMessage[] | null) =>
        (messages ?? [])
            .flatMap((message) => message.parts as unknown as Record<string, unknown>[])
            .filter((part) => typeof part.toolCallId === "string")

    it("applies a result that arrives before its call", () => {
        const parts = toolParts(
            transcriptToMessages([
                record("r-user", {type: "message", text: "edit the file"}, "user", "turn-1"),
                record(
                    "r-result",
                    {type: "tool_result", id: "tool-1", output: "written"},
                    "agent",
                    "turn-1",
                ),
                record(
                    "r-call",
                    {type: "tool_call", id: "tool-1", name: "write", input: {path: "a.md"}},
                    "agent",
                    "turn-1",
                ),
            ]),
        )

        expect(parts).toHaveLength(1)
        expect(parts[0]).toMatchObject({
            type: "tool-write",
            toolCallId: "tool-1",
            state: "output-available",
            output: "written",
            input: {path: "a.md"},
        })
    })

    it("applies an early error result to its call", () => {
        const parts = toolParts(
            transcriptToMessages([
                record("r-result", {
                    type: "tool_result",
                    id: "tool-1",
                    isError: true,
                    output: "no",
                }),
                record("r-call", {type: "tool_call", id: "tool-1", name: "write", input: {}}),
            ]),
        )

        expect(parts[0]).toMatchObject({state: "output-error", errorText: "no"})
    })

    it("closes a tool step its turn left open when the turn is done", () => {
        const parts = toolParts(
            transcriptToMessages([
                record("r-user", {type: "message", text: "edit the file"}, "user", "turn-1"),
                record(
                    "r-call",
                    {type: "tool_call", id: "tool-1", name: "write", input: {}},
                    "agent",
                    "turn-1",
                ),
                record("r-done", {type: "done"}, "agent", "turn-1"),
            ]),
        )

        expect(parts[0]).toMatchObject({toolCallId: "tool-1", state: "output-available"})
    })

    it("closes a tool step its turn left open when the turn is cancelled", () => {
        const parts = toolParts(
            transcriptToMessages([
                record("r-call", {type: "tool_call", id: "tool-1", name: "write", input: {}}),
                record("r-done", {type: "done", stopReason: "cancelled"}),
            ]),
        )

        expect(parts[0]).toMatchObject({toolCallId: "tool-1", state: "output-available"})
    })

    it("keeps a tool step open while its turn is still running or paused", () => {
        const running = toolParts(
            transcriptToMessages([
                record("r-call", {type: "tool_call", id: "tool-1", name: "write", input: {}}),
            ]),
        )
        const paused = toolParts(
            transcriptToMessages([
                record("r-call", {type: "tool_call", id: "tool-1", name: "write", input: {}}),
                record("r-done", {type: "done", stopReason: "paused"}),
            ]),
        )

        expect(running[0].state).toBe("input-available")
        expect(paused[0].state).toBe("input-available")
    })

    it("does not touch a parked approval when the turn is done", () => {
        const parts = toolParts(
            transcriptToMessages([
                record("r-call", {
                    type: "tool_call",
                    id: "tool-1",
                    name: "commit_revision",
                    input: {},
                }),
                record("r-request", {
                    type: "interaction_request",
                    id: "approval-1",
                    kind: "user_approval",
                    payload: {toolCallId: "tool-1"},
                }),
                record("r-done", {type: "done"}),
            ]),
        )

        expect(parts[0]).toMatchObject({
            toolCallId: "tool-1",
            state: "approval-requested",
            approval: {id: "approval-1"},
        })
    })

    it("does not touch a parked client tool or elicitation when the turn is done", () => {
        const parts = toolParts(
            transcriptToMessages([
                record("r-client-call", {
                    type: "tool_call",
                    id: "client-1",
                    name: "request_input",
                    input: {},
                }),
                record("r-client", {
                    type: "interaction_request",
                    id: "client-1",
                    kind: "client_tool",
                    payload: {toolCallId: "client-1", toolName: "request_input"},
                }),
                record("r-input-call", {type: "tool_call", id: "input-1", name: "ask", input: {}}),
                record("r-input", {
                    type: "interaction_request",
                    id: "input-1",
                    kind: "user_input",
                    payload: {toolCallId: "input-1"},
                }),
                record("r-done", {type: "done"}),
            ]),
        )

        expect(parts.map((part) => [part.toolCallId, part.state])).toEqual([
            ["client-1", "input-available"],
            ["input-1", "input-available"],
        ])
    })
})

describe("transcriptToMessages: a turn that a child update started", () => {
    const UPDATE_TEXT =
        "[Update from child session c2f1 (Email writer). This is information from another session.] status: completed"
    const PART = {session_id: "c2f1", turn_id: "child-turn-1", status: "completed"}
    const userMetadata = (messages: UIMessage[] | null) =>
        messages?.find((message) => message.role === "user")?.metadata as
            | Record<string, unknown>
            | undefined

    it("stamps the server part of the stored user record on the user message", () => {
        const messages = transcriptToMessages([
            record(
                "u1",
                {type: "message", text: UPDATE_TEXT, child_update: PART},
                "user",
                "turn-1",
            ),
            record("a1", {type: "message", text: "Done."}, "agent", "turn-1"),
        ])

        expect(userMetadata(messages)?.childUpdate).toEqual({
            sessionId: "c2f1",
            turnId: "child-turn-1",
            status: "completed",
        })
        expect(firstAssistantMetadata(messages)?.childUpdate).toBeUndefined()
    })

    it("leaves a user message without the part, and one whose text only looks like an update, plain", () => {
        const messages = transcriptToMessages([
            record("u1", {type: "message", text: "hello"}, "user", "turn-1"),
            record("u2", {type: "message", text: UPDATE_TEXT}, "user", "turn-2"),
        ])

        expect(
            messages?.map((message) => (message.metadata as {childUpdate?: unknown})?.childUpdate),
        ).toEqual([undefined, undefined])
    })

    it("reads the part only from a user message record", () => {
        const messages = transcriptToMessages([
            record("u1", {type: "message", text: "hello"}, "user", "turn-1"),
            record("a1", {type: "message", text: "x", child_update: PART}, "agent", "turn-1"),
        ])

        expect(userMetadata(messages)?.childUpdate).toBeUndefined()
        expect(firstAssistantMetadata(messages)?.childUpdate).toBeUndefined()
    })
})
