/**
 * `foldPermissions` — the batch half of the approval card's auto-approve grant.
 *
 * Worth its own test because the failure is silent: every `with*` helper returns a WHOLE new
 * `parameters`, so granting N tools by calling the single-tool path N times keeps only the last
 * one. The fold has to thread each result into the next call, and these tests fail if it stops.
 */
import {readHarnessAllowList} from "@agenta/entity-ui/tool-permission"
import {describe, expect, it} from "vitest"

import {foldPermissions} from "../../../src/hooks/useAlwaysAllowTool"

const harnessConfig = () => ({harness: {permissions: {allow: [], ask: [], deny: []}}})
const gates = (...toolNames: string[]) => toolNames.map((toolName) => ({toolName}))

const agentaTools = (parameters: Record<string, unknown> | null) =>
    (
        (parameters?.tools as {type?: string; tools?: Record<string, string>}[]).find(
            (tool) => tool.type === "agenta_tools",
        ) ?? {}
    ).tools

describe("foldPermissions", () => {
    it("lands every harness tool in one config, not just the last", () => {
        const {next, applied} = foldPermissions(
            harnessConfig(),
            gates("bash", "Write", "Read"),
            true,
        )

        // The rule list stores the canonical built-in name; `applied` keeps the gate name verbatim.
        expect(applied.map((entry) => entry.toolName)).toEqual(["bash", "Write", "Read"])
        expect(readHarnessAllowList(next)).toEqual(["Bash", "Write", "Read"])
    })

    it("skips a tool that no field can allow, and keeps the rest", () => {
        const {next, applied} = foldPermissions(
            harnessConfig(),
            gates("bash", "request_input", "mcp__notion__search", "Write"),
            true,
        )

        expect(applied.map((entry) => entry.toolName)).toEqual(["bash", "Write"])
        expect(readHarnessAllowList(next)).toEqual(["Bash", "Write"])
    })

    it("collapses a repeated tool to one entry", () => {
        const {next, applied} = foldPermissions(harnessConfig(), gates("bash", "bash"), true)

        expect(applied).toHaveLength(1)
        expect(readHarnessAllowList(next)).toEqual(["Bash"])
    })

    it("collapses one Agenta tool named by two harnesses to one write", () => {
        const config = {
            harness: {permissions: {allow: []}},
            tools: [{type: "agenta_tools", tools: {start_session: "ask", commit_revision: "ask"}}],
        }
        const {next, applied} = foldPermissions(
            config,
            gates("start_session", "mcp__agenta-tools__start_session", "commit_revision"),
            true,
        )

        expect(applied.map((entry) => entry.toolName)).toEqual(["start_session", "commit_revision"])
        expect(agentaTools(next)).toEqual({start_session: "allow", commit_revision: "allow"})
        expect(readHarnessAllowList(next)).toEqual([])
    })

    it("reverses the whole batch when allowed is false", () => {
        const {next: granted} = foldPermissions(harnessConfig(), gates("bash", "Write"), true)
        const {next: revoked} = foldPermissions(granted, gates("bash", "Write"), false)

        expect(readHarnessAllowList(revoked)).toEqual([])
    })

    it("applies nothing when no gate has a field", () => {
        const {applied} = foldPermissions(
            harnessConfig(),
            gates("request_secret", "mcp__linear__create_issue"),
            true,
        )

        expect(applied).toEqual([])
    })
})
