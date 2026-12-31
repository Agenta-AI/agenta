import type {UIMessage} from "ai"
import {describe, expect, it} from "vitest"

import {sideEffectingToolsInRange} from "../../../src/assets/rewind"

const textMessage = (id: string, text: string): UIMessage =>
    ({id, role: "user", parts: [{type: "text", text}]}) as unknown as UIMessage

const toolMessage = (id: string, toolName: string, state: string): UIMessage =>
    ({
        id,
        role: "assistant",
        parts: [{type: `tool-${toolName}`, state}],
    }) as unknown as UIMessage

describe("sideEffectingToolsInRange", () => {
    it("reports a side-effecting tool that already produced output", () => {
        const messages = [
            textMessage("m1", "send it"),
            toolMessage("m2", "send_email", "output-available"),
        ]
        expect(sideEffectingToolsInRange(messages)).toEqual(["send_email"])
    })

    it("ignores read-only tools even when they ran", () => {
        const messages = [toolMessage("m1", "search_docs", "output-available")]
        expect(sideEffectingToolsInRange(messages)).toEqual([])
    })

    it("ignores tools named for reading, also under an MCP wrapper", () => {
        const messages = [
            toolMessage("m1", "mcp__agenta-tools__list_schedules", "output-available"),
            toolMessage("m2", "read_agent_config", "output-available"),
            toolMessage("m3", "mcp__agenta-tools__rename_session", "output-available"),
        ]
        expect(sideEffectingToolsInRange(messages)).toEqual(["mcp__agenta-tools__rename_session"])
    })

    it("keeps a reading verb that also writes", () => {
        const messages = [
            toolMessage("m1", "find_and_replace", "output-available"),
            toolMessage("m2", "get_or_create_issue", "output-available"),
        ]
        expect(sideEffectingToolsInRange(messages)).toEqual([
            "find_and_replace",
            "get_or_create_issue",
        ])
    })

    it("ignores tool calls that never ran (still pending, denied, or errored)", () => {
        const messages = [
            toolMessage("m1", "send_email", "input-available"),
            toolMessage("m2", "send_email", "output-denied"),
            toolMessage("m3", "send_email", "output-error"),
        ]
        expect(sideEffectingToolsInRange(messages)).toEqual([])
    })

    it("flags a completed write inside a FAILED turn (the retry range)", () => {
        // #6362 review: a retryable model error (rate_limited) can land AFTER a tool already
        // wrote. The retry affordance regenerates from the failed assistant message, so the
        // range starting AT that message must surface the completed write for the warning.
        const failedTurn = {
            id: "m1",
            role: "assistant",
            parts: [
                {type: "tool-create_issue", state: "output-available"},
                {type: "data-agent-error", data: {code: "rate_limited", text: "429"}},
            ],
        } as unknown as UIMessage
        expect(sideEffectingToolsInRange([failedTurn])).toEqual(["create_issue"])
    })

    it("dedupes repeated tool names across messages", () => {
        const messages = [
            toolMessage("m1", "send_email", "output-available"),
            toolMessage("m2", "send_email", "output-available"),
        ]
        expect(sideEffectingToolsInRange(messages)).toEqual(["send_email"])
    })
})
