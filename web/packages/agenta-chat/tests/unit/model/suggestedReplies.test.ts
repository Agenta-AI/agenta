import type {ToolUIPart} from "ai"
import {describe, expect, it} from "vitest"

import type {RenderItem} from "../../../src/model/renderModel"
import {findSuggestedReplies, repliesNotShown} from "../../../src/model/suggestedReplies"

const part = (over: Record<string, unknown> = {}): ToolUIPart =>
    ({
        type: "tool-suggest_replies",
        toolCallId: "s1",
        state: "output-available",
        input: {replies: ["From the input"]},
        output: JSON.stringify({replies: ["Open the daily agent", "Stop here"]}),
        ...over,
    }) as unknown as ToolUIPart

const tools = (index: number, parts: ToolUIPart[]): RenderItem => ({kind: "tools", index, parts})
const text = (index: number, body: string): RenderItem => ({
    kind: "part",
    index,
    part: {type: "text", text: body} as never,
})

describe("findSuggestedReplies", () => {
    it.each([
        "tool-suggest_replies",
        "tool-mcp__agenta-tools__suggest_replies",
        "tool-mcp.agenta-tools.suggest_replies",
    ])("reads the server's replies from the JSON output of %s", (type) => {
        expect(findSuggestedReplies([text(0, "Answer"), tools(1, [part({type})])])).toEqual({
            toolCallId: "s1",
            replies: ["Open the daily agent", "Stop here"],
        })
    })

    it("reads an object output too", () => {
        const found = findSuggestedReplies([
            tools(0, [part({output: {replies: ["Yes, open it"]}})]),
        ])
        expect(found?.replies).toEqual(["Yes, open it"])
    })

    it("offers nothing when a later tool call follows it", () => {
        const later = part({type: "tool-read", toolCallId: "r1", output: "file"})
        expect(findSuggestedReplies([tools(0, [part(), later])])).toBeNull()
        expect(findSuggestedReplies([tools(0, [part()]), tools(1, [later])])).toBeNull()
    })

    it("still offers the replies when a rename follows the call", () => {
        const rename = part({type: "tool-mcp__agenta-tools__rename_session", toolCallId: "n1"})
        expect(findSuggestedReplies([tools(0, [part(), rename])])?.toolCallId).toBe("s1")
        expect(findSuggestedReplies([tools(0, [part()]), tools(1, [rename])])?.toolCallId).toBe(
            "s1",
        )
    })

    it("takes the last call when the agent called it twice", () => {
        const second = part({toolCallId: "s2", output: JSON.stringify({replies: ["Second"]})})
        expect(findSuggestedReplies([tools(0, [part(), second])])).toEqual({
            toolCallId: "s2",
            replies: ["Second"],
        })
    })

    it.each([
        ["a failed call", {state: "output-error", output: undefined, errorText: "invalid"}],
        ["a call still running", {state: "input-available", output: undefined}],
        ["no output", {output: undefined}],
        ["text that is not JSON", {output: "not json"}],
        ["an empty list", {output: JSON.stringify({replies: []})}],
        ["a blank reply", {output: JSON.stringify({replies: ["  "]})}],
        ["a reply that is not text", {output: JSON.stringify({replies: [1]})}],
        ["no call id", {toolCallId: undefined}],
    ])("offers nothing for %s", (_, over) => {
        expect(findSuggestedReplies([tools(0, [part(over)])])).toBeNull()
    })

    it("never reads the arguments", () => {
        const found = findSuggestedReplies([tools(0, [part()])])
        expect(found?.replies).not.toContain("From the input")
    })

    it("offers nothing for a turn without tools", () => {
        expect(findSuggestedReplies([text(0, "Answer")])).toBeNull()
    })
})

describe("repliesNotShown", () => {
    it("leaves out a reply with the words of a title, whatever its case and end marks", () => {
        const replies = ["connect a channel!!", "Make it shorter.", "Share access now"]
        expect(repliesNotShown(replies, ["Connect a channel", "Share access"])).toEqual([
            "Make it shorter.",
            "Share access now",
        ])
    })

    it("reads a very long run of marks in linear time", () => {
        const long = `${"!".repeat(300_000)}a`
        const start = performance.now()
        expect(repliesNotShown([long], ["Test it"])).toEqual([long])
        expect(performance.now() - start).toBeLessThan(500)
    })
})
