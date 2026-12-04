/**
 * Unit tests for the approval-card "always allow this tool" config write-through.
 *
 * `findGrantableTool` / `withToolPermission` map a runtime gate's wire `toolName` back to its entry
 * in the agent template's `tools[]` and set a per-tool `permission`: gateway (canonical or legacy
 * slug), custom function and `type: "platform"` entries. Builtins, MCP and references have no such
 * field. `findGrantTarget` adds the Agenta tools of the `agenta_tools` entry, the tools of a
 * `gateway_connection` entry and the harness rules on top. Runs under @agenta/entity-ui's own
 * vitest runner.
 */
import {describe, expect, it} from "vitest"

import {
    findGrantableHarnessTool,
    findGrantableTool,
    gateRulePattern,
    readHarnessAllowList,
    withHarnessToolAllow,
    withToolPermission,
} from "../../src/DrillInView/SchemaControls/toolPermission"

const GATEWAY_SLUG = "tools__composio__gmail__GMAIL_SEND_EMAIL__conn1"

const canonicalGateway = (extra: Record<string, unknown> = {}) => ({
    type: "gateway",
    provider: "composio",
    integration: "gmail",
    action: "GMAIL_SEND_EMAIL",
    connection: "conn1",
    ...extra,
})

const legacyGateway = (extra: Record<string, unknown> = {}) => ({
    type: "function",
    function: {name: GATEWAY_SLUG},
    ...extra,
})

const customFn = (name: string, extra: Record<string, unknown> = {}) => ({
    type: "function",
    function: {name, parameters: {type: "object", properties: {}}},
    ...extra,
})

const wrap = (tools: unknown[]) => ({
    agent: {tools, runner: {permissions: {default: "allow_reads"}}},
})

describe("findGrantableTool", () => {
    it("matches a canonical gateway entry by its {provider,integration,action,connection} identity", () => {
        const params = wrap([canonicalGateway()])
        expect(findGrantableTool(params, GATEWAY_SLUG)).toEqual({permission: undefined})
    })

    it("matches a legacy gateway function-name slug", () => {
        const params = wrap([legacyGateway()])
        expect(findGrantableTool(params, GATEWAY_SLUG)).not.toBeNull()
    })

    it("matches a custom function tool by function.name", () => {
        const params = wrap([customFn("get_weather")])
        expect(findGrantableTool(params, "get_weather")).toEqual({permission: undefined})
    })

    it("reports the current permission when one is set", () => {
        const params = wrap([canonicalGateway({permission: "allow"})])
        expect(findGrantableTool(params, GATEWAY_SLUG)).toEqual({permission: "allow"})
    })

    it("matches a platform entry by its op, under any harness wrapper", () => {
        const params = wrap([{type: "platform", op: "commit_revision", permission: "ask"}])
        expect(findGrantableTool(params, "commit_revision")).toEqual({permission: "ask"})
        expect(findGrantableTool(params, "mcp.agenta-tools.commit_revision")).toEqual({
            permission: "ask",
        })
    })

    it("does not match a builtin, reference, MCP or unknown gate", () => {
        const params = wrap([
            {type: "builtin", name: "read"},
            {type: "reference", name: "some_workflow"},
        ])
        expect(findGrantableTool(params, "read")).toBeNull()
        expect(findGrantableTool(params, "mcp__linear__create_issue")).toBeNull()
    })

    it("returns null for a missing config / empty tools", () => {
        expect(findGrantableTool(null, GATEWAY_SLUG)).toBeNull()
        expect(findGrantableTool(wrap([]), GATEWAY_SLUG)).toBeNull()
    })
})

describe("withToolPermission", () => {
    it("sets permission on the matched entry and leaves the others untouched", () => {
        const other = customFn("keep_me")
        const params = wrap([canonicalGateway(), other])
        const next = withToolPermission(params, GATEWAY_SLUG, "allow") as {
            agent: {tools: Record<string, unknown>[]}
        }
        expect(next.agent.tools[0].permission).toBe("allow")
        expect(next.agent.tools[1]).toEqual(other)
    })

    it("removes the permission key when inheriting (undefined)", () => {
        const params = wrap([canonicalGateway({permission: "allow"})])
        const next = withToolPermission(params, GATEWAY_SLUG, undefined) as {
            agent: {tools: Record<string, unknown>[]}
        }
        expect("permission" in next.agent.tools[0]).toBe(false)
    })

    it("returns null (no write) for an ungrantable gate", () => {
        const params = wrap([{type: "builtin", name: "read"}])
        expect(withToolPermission(params, "read", "allow")).toBeNull()
    })

    it("does not mutate the input parameters", () => {
        const params = wrap([canonicalGateway()])
        const snapshot = JSON.stringify(params)
        withToolPermission(params, GATEWAY_SLUG, "allow")
        expect(JSON.stringify(params)).toBe(snapshot)
    })

    it("supports a bare template (no agent wrapper)", () => {
        const bare = {tools: [canonicalGateway()]}
        const next = withToolPermission(bare, GATEWAY_SLUG, "allow") as {
            tools: Record<string, unknown>[]
        }
        expect(next.tools[0].permission).toBe("allow")
    })
})

const wrapHarness = (permissions?: Record<string, unknown>) => ({
    agent: {
        tools: [],
        runner: {permissions: {default: "allow_reads"}},
        harness: {kind: "pi_agenta", ...(permissions ? {permissions} : {})},
    },
})

describe("gateRulePattern", () => {
    // The runner matches `pattern === gate.toolName`, and the card shows that exact string
    // (stamped as `resolvedName`). Canonicalizing an arbitrary gate would silently never match.
    it("returns a non-builtin gate name VERBATIM", () => {
        expect(gateRulePattern("Terminal")).toBe("Terminal")
        expect(gateRulePattern("terminal")).toBe("terminal")
        expect(gateRulePattern("get_weather")).toBe("get_weather")
    })

    // A built-in gate reaches the card lower-cased (the frame's part is `tool-bash`), and the
    // runner folds case for exactly these seven, so the rule is written the way the editor shows it.
    it("writes a Pi built-in under its canonical name", () => {
        expect(gateRulePattern("bash")).toBe("Bash")
        expect(gateRulePattern("Bash")).toBe("Bash")
        expect(gateRulePattern("write")).toBe("Write")
        expect(gateRulePattern("LS")).toBe("Ls")
    })

    it("refuses a name our MCP server wraps: a rule on it would match no gate", () => {
        expect(gateRulePattern("mcp.agenta-tools.commit_revision")).toBeNull()
        expect(gateRulePattern("mcp__agenta-tools__start_session")).toBeNull()
        expect(gateRulePattern("__ag__start_session")).toBeNull()
    })

    it("refuses client tools and MCP tools (mcp__ rules are dropped from the runner plan)", () => {
        expect(gateRulePattern("request_connection")).toBeNull()
        expect(gateRulePattern("request_input")).toBeNull()
        expect(gateRulePattern("mcp__agenta-tools__request_input")).toBeNull()
        expect(gateRulePattern("mcp__linear__create_issue")).toBeNull()
        expect(gateRulePattern("mcp.linear.create_issue")).toBeNull()
        expect(gateRulePattern("")).toBeNull()
    })
})

describe("findGrantableHarnessTool", () => {
    it("classifies an arbitrary harness gate verbatim and reports not-yet-allowed", () => {
        expect(findGrantableHarnessTool(wrapHarness(), "Terminal")).toEqual({
            pattern: "Terminal",
            allowed: false,
        })
        expect(findGrantableHarnessTool(wrapHarness(), "terminal")).toEqual({
            pattern: "terminal",
            allowed: false,
        })
    })

    it("reports allowed when the pattern is in harness.permissions.allow", () => {
        const params = wrapHarness({allow: ["Terminal"]})
        expect(findGrantableHarnessTool(params, "Terminal")).toEqual({
            pattern: "Terminal",
            allowed: true,
        })
        expect(readHarnessAllowList(params)).toEqual(["Terminal"])
    })

    it("returns null for an Agenta tool under a harness wrapper (its field is agenta_tools)", () => {
        expect(
            findGrantableHarnessTool(wrapHarness(), "mcp.agenta-tools.commit_revision"),
        ).toBeNull()
    })

    it("routes a Pi built-in gate into the allow list under its canonical name", () => {
        // The card's "Always allow" writes `Bash` whichever spelling the gate arrived in — the
        // same rule the permissions editor offers.
        expect(findGrantableHarnessTool(wrapHarness(), "bash")).toEqual({
            pattern: "Bash",
            allowed: false,
        })
        expect(findGrantableHarnessTool(wrapHarness({allow: ["Bash"]}), "Bash")).toEqual({
            pattern: "Bash",
            allowed: true,
        })
    })

    it("reads a hand-typed built-in rule case-insensitively, as the runner matches it", () => {
        expect(findGrantableHarnessTool(wrapHarness({allow: ["bash"]}), "Bash")).toEqual({
            pattern: "Bash",
            allowed: true,
        })
        // Only the seven built-in names fold; every other rule stays case-significant.
        expect(findGrantableHarnessTool(wrapHarness({allow: ["terminal"]}), "Terminal")).toEqual({
            pattern: "Terminal",
            allowed: false,
        })
    })

    it("does not report allowed while a higher-ranked ask or deny rule matches", () => {
        expect(
            findGrantableHarnessTool(wrapHarness({allow: ["Bash"], ask: ["Bash"]}), "Bash"),
        ).toEqual({pattern: "Bash", allowed: false})
        expect(
            findGrantableHarnessTool(wrapHarness({allow: ["Bash"], deny: ["bash"]}), "Bash"),
        ).toEqual({pattern: "Bash", allowed: false})
    })
})

describe("withHarnessToolAllow", () => {
    it("adds the pattern to harness.permissions.allow (creating the slice)", () => {
        const next = withHarnessToolAllow(wrapHarness(), "Terminal", true) as {
            agent: {harness: {permissions: {allow: string[]}}}
        }
        expect(next.agent.harness.permissions.allow).toEqual(["Terminal"])
    })

    it("is idempotent — no duplicate when already present", () => {
        const next = withHarnessToolAllow(wrapHarness({allow: ["bash"]}), "bash", true) as {
            agent: {harness: {permissions: {allow: string[]}}}
        }
        expect(next.agent.harness.permissions.allow).toEqual(["bash"])
    })

    it("removes the pattern when allowed is false, preserving other entries", () => {
        const next = withHarnessToolAllow(
            wrapHarness({allow: ["bash", "Terminal"]}),
            "bash",
            false,
        ) as {agent: {harness: {permissions: {allow: string[]}}}}
        expect(next.agent.harness.permissions.allow).toEqual(["Terminal"])
    })

    it("preserves other permission keys (e.g. default_mode)", () => {
        const next = withHarnessToolAllow(wrapHarness({default_mode: "default"}), "Bash", true) as {
            agent: {harness: {permissions: Record<string, unknown>}}
        }
        expect(next.agent.harness.permissions.default_mode).toBe("default")
        expect(next.agent.harness.permissions.allow).toEqual(["Bash"])
    })

    it("clears the pattern from ask and deny, which outrank allow at the runner", () => {
        const next = withHarnessToolAllow(
            wrapHarness({allow: [], ask: ["Bash", "Write"], deny: ["bash"]}),
            "Bash",
            true,
        ) as {agent: {harness: {permissions: {allow: string[]; ask: string[]; deny: string[]}}}}
        const permissions = next.agent.harness.permissions
        expect(permissions.allow).toEqual(["Bash"])
        expect(permissions.ask).toEqual(["Write"])
        expect(permissions.deny).toEqual([])
    })

    it("adds no case-variant duplicate beside a hand-typed rule", () => {
        const next = withHarnessToolAllow(wrapHarness({allow: ["bash"]}), "Bash", true) as {
            agent: {harness: {permissions: {allow: string[]}}}
        }
        expect(next.agent.harness.permissions.allow).toEqual(["bash"])
    })

    it("does not mutate the input parameters", () => {
        const params = wrapHarness({allow: ["Terminal"]})
        const snapshot = JSON.stringify(params)
        withHarnessToolAllow(params, "bash", true)
        expect(JSON.stringify(params)).toBe(snapshot)
    })
})
