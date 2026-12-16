import type {ToolUIPart} from "ai"
import {describe, expect, it} from "vitest"

import {
    activityFiles,
    currentStep,
    hasLiveStep,
    splitTurnActivity,
} from "../../../src/model/activitySteps"
import type {RenderItem} from "../../../src/model/renderModel"

const tool = (over: Partial<ToolUIPart> & {type?: string}): ToolUIPart =>
    ({
        type: "tool-read",
        toolCallId: `c${Math.random()}`,
        state: "output-available",
        ...over,
    }) as ToolUIPart

const text = (index: number, body: string, state?: string): RenderItem => ({
    kind: "part",
    index,
    part: {type: "text", text: body, ...(state ? {state} : {})} as never,
})
const reasoning = (index: number, body: string, state?: string): RenderItem => ({
    kind: "part",
    index,
    part: {type: "reasoning", text: body, ...(state ? {state} : {})} as never,
})
const tools = (index: number, parts: ToolUIPart[]): RenderItem => ({kind: "tools", index, parts})

describe("splitTurnActivity", () => {
    const messageTexts = (items: RenderItem[]) =>
        splitTurnActivity(items).messages.map((message) => message.part.text)

    it("folds reasoning and calls, and keeps the final text as a message", () => {
        const items = [reasoning(0, "plan"), tools(1, [tool({})]), text(2, "done")]
        const split = splitTurnActivity(items)
        expect(split.steps.map((s) => s.kind)).toEqual(["thought", "tool"])
        expect(split.messages).toEqual([
            {index: 2, part: expect.objectContaining({text: "done"}), role: "answer"},
        ])
    })

    it("never folds a message the agent wrote between calls", () => {
        const items = [text(0, "first I will look"), tools(1, [tool({})]), text(2, "the answer")]
        const split = splitTurnActivity(items)
        expect(split.steps.map((s) => s.kind)).toEqual(["tool"])
        expect(messageTexts(items)).toEqual(["first I will look", "the answer"])
    })

    it("calls a message a thought once work follows it, and only keeps it without an answer", () => {
        const roles = (items: RenderItem[], options = {}) =>
            splitTurnActivity(items, options).messages.map((m) => `${m.part.text}:${m.role}`)
        const interim = [text(0, "look first"), tools(1, [tool({})])]
        const answered = [...interim, text(2, "the answer")]
        expect(roles(answered)).toEqual(["look first:thought", "the answer:answer"])
        expect(roles(answered, {settled: true})).toEqual(["the answer:answer"])
        expect(roles(interim, {settled: true, cutShort: true})).toEqual(["look first:thought"])
        expect(roles(answered, {settled: true, cutShort: true})).toEqual(["the answer:answer"])
    })

    it("shows a message even while a call or a card follows it", () => {
        const items = [text(0, "checking"), tools(1, [tool({state: "input-available"})])]
        expect(splitTurnActivity(items).steps).toHaveLength(1)
        expect(messageTexts(items)).toEqual(["checking"])
    })

    it("folds the messages written between calls once the run is over", () => {
        const items = [
            text(0, "I'll check the plugin routes."),
            tools(1, [tool({})]),
            text(2, "I'm using the communication skill."),
            reasoning(3, "plan"),
            text(4, "Yes. The plugin exposes HTTP and MCP."),
        ]
        const split = splitTurnActivity(items, {settled: true})
        expect(split.steps.map((s) => (s.kind === "thought" ? s.text : s.kind))).toEqual([
            "I'll check the plugin routes.",
            "tool",
            "I'm using the communication skill.",
            "plan",
        ])
        expect(split.messages.map((m) => m.part.text)).toEqual([
            "Yes. The plugin exposes HTTP and MCP.",
        ])
    })

    it("keeps every message after the last step once the run is over", () => {
        const items = [tools(0, [tool({})]), text(1, "part one"), text(2, "part two")]
        expect(splitTurnActivity(items, {settled: true}).messages.map((m) => m.part.text)).toEqual([
            "part one",
            "part two",
        ])
    })

    it("keeps the last message when the run ended on a step", () => {
        const items = [
            text(0, "looking"),
            tools(1, [tool({})]),
            text(2, "still going"),
            tools(3, [tool({})]),
        ]
        const split = splitTurnActivity(items, {settled: true})
        expect(split.steps.map((s) => (s.kind === "thought" ? s.text : s.kind))).toEqual([
            "looking",
            "tool",
            "tool",
        ])
        expect(split.messages.map((m) => m.part.text)).toEqual(["still going"])
    })

    it("keeps a folded message between two writes in order", () => {
        const items = [
            tools(0, [tool({type: "tool-write", input: {file_path: "a.md"}} as never)]),
            text(1, "now the second file"),
            tools(2, [tool({type: "tool-write", input: {file_path: "b.md"}} as never)]),
            text(3, "both written"),
        ]
        const settled = splitTurnActivity(items, {settled: true}).steps
        expect(settled.map((s) => (s.kind === "thought" ? s.text : s.kind))).toEqual([
            "tool",
            "now the second file",
            "tool",
        ])
        expect(splitTurnActivity(items).steps).toHaveLength(1)
    })

    it("counts only the steps the fold shows when it picks the answer", () => {
        const items = [
            text(0, "checking"),
            tools(1, [tool({})]),
            text(2, "part one"),
            text(3, "part two"),
            tools(4, [tool({type: "tool-rename_agent", input: {name: "y"}} as never)]),
        ]
        const split = splitTurnActivity(items, {settled: true})
        expect(split.steps.map((s) => (s.kind === "thought" ? s.text : s.kind))).toEqual([
            "checking",
            "tool",
        ])
        expect(split.messages.map((m) => m.part.text)).toEqual(["part one", "part two"])
    })

    it("shows a message still being written", () => {
        expect(messageTexts([tools(0, [tool({})]), text(1, "I will now", "streaming")])).toEqual([
            "I will now",
        ])
    })

    it("skips an empty text", () => {
        expect(messageTexts([text(0, "  "), tools(1, [tool({})])])).toEqual([])
    })

    it("hides a failed call but keeps a deferred one", () => {
        const items = [
            tools(0, [
                tool({state: "output-error", errorText: "boom"} as never),
                tool({
                    state: "output-error",
                    errorText: "DEFERRED_NOT_EXECUTED: waiting on another approval",
                } as never),
            ]),
        ]
        const split = splitTurnActivity(items)
        expect(split.steps).toHaveLength(1)
    })

    it("hides housekeeping renames from the fold", () => {
        const items = [
            tools(0, [
                tool({type: "tool-__ag__rename_session", input: {title: "x"}} as never),
                tool({type: "tool-rename_agent", input: {name: "y"}} as never),
                tool({}),
            ]),
        ]
        expect(splitTurnActivity(items).steps).toHaveLength(1)
    })

    it("keeps the answer when suggest_replies and a thought follow it", () => {
        const suggest = tool({
            type: "tool-mcp__agenta-tools__suggest_replies",
            input: {replies: ["Open it"]},
        } as never)
        const items = [
            tools(0, [tool({})]),
            text(1, "The answer"),
            tools(2, [suggest]),
            reasoning(3, "done", "done"),
        ]
        const split = splitTurnActivity(items, {settled: true})
        expect(split.messages.map((m) => m.part.text)).toEqual(["The answer"])
        expect(split.steps.map((step) => step.kind)).toEqual(["tool", "thought"])
    })

    it("keeps the answer written after suggest_replies, the asked-for order", () => {
        const suggest = tool({
            type: "tool-mcp__agenta-tools__Suggest_Replies",
            input: {replies: ["Open it"]},
        } as never)
        const items = [tools(0, [tool({})]), tools(1, [suggest]), text(2, "The answer")]
        const split = splitTurnActivity(items, {settled: true})
        expect(split.messages.map((m) => m.part.text)).toEqual(["The answer"])
        expect(split.steps.map((step) => step.kind)).toEqual(["tool"])
    })

    it("still folds a preamble when a thought follows a rename", () => {
        const rename = tool({type: "tool-rename_session", input: {name: "x"}} as never)
        const items = [
            text(0, "Sure, let me look"),
            tools(1, [rename]),
            reasoning(2, "checking", "done"),
            text(3, "Answer"),
        ]
        const split = splitTurnActivity(items, {settled: true})
        expect(split.messages.map((m) => m.part.text)).toEqual(["Answer"])
    })

    it("folds a run of writes into one step and counts their files", () => {
        const items = [
            tools(0, [
                tool({type: "tool-write", input: {file_path: "a.md"}} as never),
                tool({type: "tool-write", input: {file_path: "notes/b.md"}} as never),
                tool({type: "tool-edit", input: {file_path: "a.md"}} as never),
            ]),
        ]
        const split = splitTurnActivity(items)
        expect(split.steps).toHaveLength(1)
        expect(activityFiles(split.steps).map((f) => f.path)).toEqual(["a.md", "notes/b.md"])
    })

    it("names the step in flight", () => {
        const running = tool({state: "input-available"})
        const items = [reasoning(0, "x", "done"), tools(1, [tool({}), running])]
        const step = currentStep(splitTurnActivity(items).steps)
        expect(step?.kind).toBe("tool")
        expect(step && step.kind === "tool" ? step.part : null).toBe(running)
    })

    it("reads an answered approval whose result never came as not in flight", () => {
        const answered = tool({
            type: "tool-write_drive",
            state: "approval-responded",
            approval: {id: "approval-1", approved: true},
        } as never)
        const steps = splitTurnActivity([tools(0, [tool({}), answered])]).steps
        expect(hasLiveStep(steps)).toBe(false)
    })
})
