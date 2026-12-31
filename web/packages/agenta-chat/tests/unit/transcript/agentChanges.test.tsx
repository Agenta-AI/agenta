// @vitest-environment jsdom
/** What the builder's write tools leave in the chat, and how the timeline words them. */
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

const {AgentChanges} = await import("../../../src/transcript/changes")
const {buildTurnRenderItems} = await import("../../../src/model/renderModel")
const {toolCacheEffect} = await import("../../../src/model/settledTools")
const {resolveToolDisplay} = await import("../../../src/skin/registry")

const agent = {id: "agent-7", name: "Email Summary", slug: "email-summary"}

const part = (tool: string, input: Record<string, unknown>, fields: Record<string, unknown>) => ({
    type: `tool-${tool}`,
    toolCallId: `call-${tool}`,
    input: {agent: "email-summary", ...input},
    approval: {id: `perm-${tool}`, approved: true},
    ...fields,
})

const schedule = part(
    "create_agent_schedule",
    {name: "Morning summary", data: {event_key: "morning", schedule: "0 8 * * *"}},
    {state: "output-available", output: {agent, schedule: {id: "s1", name: "Morning summary"}}},
)
const trigger = part(
    "create_agent_subscription",
    {name: "Pull request opened", connection_id: "c1", data: {event_key: "GITHUB_PR"}},
    {
        state: "output-available",
        output: JSON.stringify({agent, subscription: {id: "t1", name: "Pull request opened"}}),
    },
)
const file = part(
    "write_agent_file",
    {path: "job-hunt/profile.md", content: "# Profile"},
    {state: "output-available", output: {agent, drive_id: "d1", path: "job-hunt/profile.md"}},
)

const changes = (parts: unknown[], finished = true) => {
    render(<AgentChanges parts={parts} actions={{}} finished={finished} />)
    return document.body.textContent ?? ""
}
afterEach(cleanup)

const conflict = `tool call tools.agenta.edit_agent_config failed: The workflow head changed.\n${JSON.stringify(
    {code: "revision_conflict", message: "The workflow head changed.", retryable: false},
)}`
const edit = (id: string, fields: Record<string, unknown>, name = "Support triage") => ({
    type: "tool-edit_agent_config",
    toolCallId: id,
    input: {
        agent: name,
        base_revision_id: "rev-4",
        operations: [
            {operation: "set", target: ["parameters", "agent", "llm", "model"], value: "x"},
        ],
    },
    approval: {id: `perm-${id}`, approved: true},
    ...fields,
})
const refused = edit("c1", {state: "output-error", errorText: conflict})
const committed = (name?: string) =>
    edit(
        "c2",
        {
            state: "output-available",
            output: {
                status: "committed",
                agent: {id: "agent-1", name: name ?? "Support triage"},
                revision: {id: "rev-5", version: "5"},
            },
        },
        name,
    )

describe("chg-conflict: two edits on one base", () => {
    const malformed = {...refused, input: {" agent": "Support triage"}}
    it.each<[string, unknown[], boolean]>([
        ["nothing came after it", [refused], true],
        ["the next edit was denied", [refused, edit("c2", {state: "output-denied"})], true],
        ["the next save was another agent's", [refused, committed("Refund checker")], true],
        ["a later save made the same change", [refused, committed()], false],
        ["a later save repeated a call that named no agent", [malformed, committed()], false],
    ])("%s: the card shows with Try again, or not at all", (_, parts, shown) => {
        render(<AgentChanges parts={parts} actions={{onTryAgain: () => undefined}} finished />)
        expect(Boolean(screen.queryByText("Changes not saved"))).toBe(shown)
        expect(Boolean(screen.queryByRole("button", {name: "Try again"}))).toBe(shown)
    })
})

describe("chg-agent: what the builder's write tools made", () => {
    it("names each thing and its agent", () => {
        const text = changes([schedule, trigger, file])
        for (const words of ["Morning summary", "Pull request opened", "profile.md"])
            expect(text).toContain(words)
        expect(text.match(/Email Summary/g)).toHaveLength(3)
        // No version, so nothing to review.
        expect(screen.queryByRole("button", {name: "Review"})).toBeNull()
    })

    it("shows nothing for a denied call, and says why a refused one saved nothing", () => {
        const denied = {...schedule, state: "output-denied", output: undefined}
        expect(changes([denied])).toBe("")
        const refused = {
            ...file,
            state: "output-error",
            output: undefined,
            errorText: `write_agent_file failed\n${JSON.stringify({code: "access_denied", message: "No."})}`,
        }
        expect(changes([refused])).not.toBe("")
    })

    it("names an unnamed trigger by its event", () => {
        const unnamed = {
            ...trigger,
            input: {agent: "email-summary", connection_id: "c1", data: {event_key: "GITHUB_PR"}},
            output: {agent, subscription: {id: "t1"}},
        }
        expect(changes([unnamed])).toContain("GITHUB_PR")
    })

    it("shows nothing for a call that never asked", () => {
        const {approval: _approval, ...allowed} = schedule
        expect(changes([allowed])).toBe("")
    })
})

describe("the fold rows", () => {
    it("word the builder's tools like the agent's own and name the agent", () => {
        const row = (tool: string) => {
            const display = resolveToolDisplay(`mcp__agenta-tools__${tool}`, {agent: "x"})
            return [display.activity.done, display.summary?.({agent: "x"}, {agent})]
        }
        expect(row("create_agent_schedule")).toEqual(["Created a schedule", "Email Summary"])
        expect(row("create_agent_subscription")).toEqual(["Created a trigger", "Email Summary"])
        expect(row("write_agent_file")).toEqual(["Wrote a file", "Email Summary"])
    })

    it("show nothing for the next steps tool", () => {
        const items = buildTurnRenderItems(
            [
                {type: "text", text: "Ready."},
                {
                    type: "tool-suggest_next_steps",
                    toolCallId: "n1",
                    state: "output-available",
                    input: {agent: "email-summary", steps: []},
                    output: {agent, steps: []},
                },
            ] as never,
            {executed: new Set(), isClientToolPart: () => false},
        )
        expect(items.map((item) => item.kind)).toEqual(["part"])
    })
})

describe("the cache effects", () => {
    it("refresh the schedule and trigger lists", () => {
        expect(toolCacheEffect("create_agent_schedule")).toBe("trigger-schedules")
        expect(toolCacheEffect("mcp__agenta-tools__create_agent_subscription")).toBe(
            "trigger-subscriptions",
        )
        expect(toolCacheEffect("write_agent_file")).toBeNull()
    })
})
