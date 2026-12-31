/** The one line the empty chat says about an agent. */
import {describe, expect, it} from "vitest"

import {agentSummary} from "../../src/agent/AgentIntroCard"

const agent = (agents_md?: string) => ({agent: {instructions: {agents_md}}})

describe("sm-intro, sm-empty", () => {
    it.each([
        [
            "the first line after the agent's own name",
            "# Writer\n\nWrites notes.\nMore.",
            "Writes notes.",
        ],
        ["nothing without instructions", undefined, null],
        ["nothing when only the name is there", "# Writer\n", null],
        ["a long line cut", "x".repeat(200), `${"x".repeat(160)}…`],
    ])("says %s", (_, md, line) => {
        expect(agentSummary(agent(md), "Writer")).toBe(line)
    })
})
