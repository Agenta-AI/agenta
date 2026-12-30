/** Which section of the Agent tab each class of configuration change marks. */
import {classifyAgentChanges} from "@agenta/entities/workflow/commitDiff"
import {describe, expect, it} from "vitest"

import {commitDiffTextNow} from "../../src/changes/commitDiffText"
import {toSectionChanges} from "../../src/DrillInView/SchemaControls/agentTemplate/sectionChanges"

const template = (overrides: Record<string, unknown> = {}) => ({
    instructions: {agents_md: "You are a friendly hello-world agent."},
    llm: {model: "gpt-5", provider: "openai"},
    tools: [],
    harness: {kind: "claude"},
    runner: {permissions: {default: "allow_reads"}},
    sandbox: {kind: "local"},
    ...overrides,
})

const changesFor = (overrides: Record<string, unknown>) =>
    toSectionChanges(classifyAgentChanges(template(overrides), template(), commitDiffTextNow()))

describe("toSectionChanges", () => {
    it.each([
        ["subagents", {tools: [{type: "reference", slug: "hourly-news", name: "News"}]}],
        ["tools", {tools: [{function: {name: "send_email", parameters: {}}}]}],
        ["model-harness", {harness: {kind: "pi_core"}}],
        ["permissions", {runner: {permissions: {default: "allow"}}}],
        [
            "advanced",
            {
                runner: {
                    permissions: {default: "allow_reads", rules: [{tool: "x", policy: "deny"}]},
                },
            },
        ],
        ["advanced", {harness: {kind: "claude", permissions: {allow: ["Terminal"]}}}],
    ])("marks only %s", (key, overrides) => {
        expect([...changesFor(overrides).keys]).toEqual([key])
    })

    it("names the sandbox only when the sandbox itself changed", () => {
        expect(changesFor({sandbox: {kind: "daytona"}}).sandboxChanged).toBe(true)
        expect(
            changesFor({sandbox: {kind: "local", permissions: {filesystem: "readonly"}}})
                .sandboxChanged,
        ).toBe(false)
    })

    it("marks nothing for the same template", () => {
        expect(changesFor({}).keys.size).toBe(0)
    })
})
