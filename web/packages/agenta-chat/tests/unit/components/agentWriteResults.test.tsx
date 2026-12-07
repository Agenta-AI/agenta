/**
 * After the answer, the builder's schedule, trigger and file cards become result pills; their
 * steps in the fold name the agent; the next steps tool has no row in the fold.
 */
import {renderToStaticMarkup} from "react-dom/server"
import {describe, expect, it} from "vitest"

const {ChangeResultRows} = await import("../../../src/components/ChangeResultRow")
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

describe("the result rows of the agent write tools", () => {
    it("names what each call made, and the agent", () => {
        const html = renderToStaticMarkup(
            <ChangeResultRows parts={[schedule, trigger, file]} finished />,
        )
        // Each is a pill on its name, in a sentence (no answer names them here).
        const pill = (before: string, name: string) =>
            new RegExp(
                `${before} <button[^>]*data-testid="change-result-pill"[^>]*>(?:(?!</button>)[^])*${name}`,
            )
        expect(html).toMatch(pill("Created the schedule", "Morning summary"))
        expect(html).toMatch(pill("Created the trigger", "Pull request opened"))
        expect(html).toMatch(pill("Wrote", "job-hunt/profile.md"))
        // No version, so nothing to view or revert.
        expect(html).not.toContain(">View<")
        expect(html).not.toContain(">Revert<")
    })

    it("draws no line for a denied call, and a line for a refused one", () => {
        const denied = {...schedule, state: "output-denied", output: undefined}
        const refused = {
            ...file,
            state: "output-error",
            output: undefined,
            errorText: `write_agent_file failed\n${JSON.stringify({code: "access_denied", message: "No."})}`,
        }
        const html = renderToStaticMarkup(<ChangeResultRows parts={[denied, refused]} finished />)
        expect(html).not.toContain('data-testid="change-result-denied"')
        expect(html).toContain('data-testid="change-result-access_denied"')
    })

    it("names an unnamed trigger by its event", () => {
        const unnamed = {
            ...trigger,
            input: {agent: "email-summary", connection_id: "c1", data: {event_key: "GITHUB_PR"}},
            output: {agent, subscription: {id: "t1"}},
        }
        const html = renderToStaticMarkup(<ChangeResultRows parts={[unnamed]} finished />)
        expect(html).toMatch(/Created the trigger <button[^]*GITHUB_PR/)
    })

    it("has no row for a call that never asked", () => {
        const {approval: _approval, ...allowed} = schedule
        expect(renderToStaticMarkup(<ChangeResultRows parts={[allowed]} finished />)).toBe("")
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
