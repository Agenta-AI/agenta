import type {ToolUIPart} from "ai"
import {describe, expect, it} from "vitest"

import {formatStepTime} from "../../../src/hooks/useTurnClock"
import {stepFigure} from "../../../src/model"

const call = (name: string, output: unknown, input: object = {}) =>
    ({
        type: `tool-${name}`,
        toolCallId: name,
        state: "output-available",
        input,
        output,
    }) as unknown as ToolUIPart
const AGENTS = "mcp__agenta-tools__list_agents"

describe("the figure at the right of a step", () => {
    it.each<[string, ToolUIPart, object]>([
        ["the only list", call(AGENTS, '{"agents":[1,2,3],"cursor":null}'), {count: 3}],
        ["the count it states", call(AGENTS, {count: 8, connections: [1], x: [1]}), {count: 8}],
        [
            "the results among other lists",
            call("mcp__agenta-tools__search_tools", {results: [], connected_integrations: [1]}),
            {count: 0},
        ],
        ["a text that says what it found", call("Grep", "Found 14 files\na.ts"), {count: 14}],
    ])("counts %s", (_name, part, expected) => {
        expect(stepFigure([part], 400)).toMatchObject({kind: "results", ...expected})
    })

    it.each<[string, ToolUIPart]>([
        ["one page of a longer list", call(AGENTS, {agents: [1, 2], cursor: "next"})],
        ["a call that lists nothing", call("Bash", {lines: [1, 2]})],
        ["a text of unknown length", call("WebSearch", "Some page\nAnother page")],
    ])("shows the time of %s", (_name, part) => {
        expect(stepFigure([part], 400)).toEqual({kind: "time", ms: 400})
        expect(stepFigure([part], undefined)).toBeNull()
    })

    it("shows the lines of every folded edit, before any time", () => {
        const edit = (to: string) =>
            call("Edit", "ok", {file_path: "a.ts", old_string: "x", new_string: to})
        expect(stepFigure([edit("y"), edit("y\nz")], 400)).toEqual({
            kind: "lines",
            added: 3,
            removed: 2,
        })
    })

    it.each([
        [20, "<0.1 s"],
        [400, "0.4 s"],
        [3140, "3.1 s"],
        [9960, "10 s"],
        [64_000, "1 m 4 s"],
    ])("writes %i ms as %s", (ms, text) => expect(formatStepTime(ms)).toBe(text))
})
