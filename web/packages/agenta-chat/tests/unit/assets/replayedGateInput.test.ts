/** A gate re-raised in a later turn must show the call it asks about (D-03, 2026-12-24).
 *
 * Claude Code announces a parallel call before its arguments arrive, so the durable `tool_call`
 * row can hold `input: {}`. When the runner defers that call and asks for it in the next turn, the
 * `interaction_request` carries the real arguments as `toolCall.rawInput`. The live stream re-sends
 * them (stream.py `_interaction_parts`, `elif real_input`); the replay must do the same, or the dock
 * reads "The agent wants your approval before mkdir -p …" with no Command box at all. */
import type {SessionRecord} from "@agenta/entities/session"
import {describe, expect, it} from "vitest"

import {transcriptToMessages} from "../../../src/assets/transcriptToMessages"
import {describeApproval} from "../../../src/model/approvalPreview"
import {getPendingApprovals} from "../../../src/model/approvals"

const COMMAND =
    "mkdir -p agent-files/t2-with-a-very-long-directory-name-that-should-truncate-or-wrap-in-the-dock-row-" +
    "a".repeat(80) +
    " && touch agent-files/t2.txt"

const record = (id: string, payload: Record<string, unknown>, turnId: string): SessionRecord => ({
    id,
    session_id: "session-1",
    project_id: "project-1",
    event_index: null,
    sender: "agent",
    session_update: String(payload.type),
    payload,
    turn_id: turnId,
    created_at: null,
})

/** The records of the regression session, trimmed to the deferred call and its later gate. */
const deferredThenAsked = (): SessionRecord[] => [
    record("r84", {type: "tool_call", id: "call-1", name: "Bash", input: {command: "true"}}, "t1"),
    record("r85", {type: "tool_call", id: "call-2", name: "Bash", input: {}}, "t1"),
    record(
        "r87",
        {
            type: "tool_result",
            id: "call-2",
            output: "DEFERRED_NOT_EXECUTED: paused for another approval; retry the same call if still required.",
            isError: true,
        },
        "t1",
    ),
    record("r88", {type: "done", stopReason: "paused"}, "t1"),
    record(
        "r92",
        {
            type: "interaction_request",
            id: "approval-2",
            kind: "user_approval",
            payload: {
                toolCallId: "call-2",
                toolCall: {
                    kind: "execute",
                    title: COMMAND,
                    status: "pending",
                    rawInput: {command: COMMAND},
                    toolCallId: "call-2",
                    resolvedName: COMMAND,
                },
            },
        },
        "t2",
    ),
    record("r93", {type: "done", stopReason: "paused"}, "t2"),
]

describe("a deferred call asked for in a later turn", () => {
    it("keeps the arguments the gate carries", () => {
        const [approval] = getPendingApprovals(transcriptToMessages(deferredThenAsked()) ?? [])
        expect(approval?.input).toEqual({command: COMMAND})
    })

    it("shows the whole command in the card, not a cut title in the sentence", () => {
        const [approval] = getPendingApprovals(transcriptToMessages(deferredThenAsked()) ?? [])
        expect(describeApproval(approval!)).toEqual({
            sentence: "The agent wants your approval before running a command.",
            items: [{title: "Command", detail: COMMAND}],
        })
    })

    it("keeps the call's own arguments when the gate carries none", () => {
        const records = deferredThenAsked().map((entry) =>
            entry.id === "r85"
                ? record(
                      "r85",
                      {type: "tool_call", id: "call-2", name: "Bash", input: {command: COMMAND}},
                      "t1",
                  )
                : entry.id === "r92"
                  ? record(
                        "r92",
                        {
                            type: "interaction_request",
                            id: "approval-2",
                            kind: "user_approval",
                            payload: {
                                toolCallId: "call-2",
                                toolCall: {kind: "execute", title: COMMAND},
                            },
                        },
                        "t2",
                    )
                  : entry,
        )
        const [approval] = getPendingApprovals(transcriptToMessages(records) ?? [])
        expect(approval?.input).toEqual({command: COMMAND})
    })
})

describe("a multi-line command", () => {
    it("keeps its line breaks, which separate the commands that run", () => {
        const script = "rm -rf build\nnpm run build\n"
        const preview = describeApproval({
            approvalId: "a",
            toolName: "Bash",
            input: {command: script},
            manifest: undefined,
        } as never)
        expect(preview.items).toEqual([{title: "Command", detail: "rm -rf build\nnpm run build"}])
    })

    it.each([
        ["line breaks", `echo ok${"\n".repeat(4100)}rm -rf /x`, "echo ok\nrm -rf /x"],
        ["text", `echo ${"a".repeat(5000)}\nrm -rf /x`, `echo ${"a".repeat(5000)}\nrm -rf /x`],
    ])("never hides a command behind a lot of %s", (_, command, detail) => {
        const preview = describeApproval({approvalId: "a", toolName: "Bash", input: {command}})
        expect(preview.items).toEqual([{title: "Command", detail}])
    })
})
