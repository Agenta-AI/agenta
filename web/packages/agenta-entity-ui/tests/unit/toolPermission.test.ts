/**
 * Unit tests for the approval-card "always allow this tool" config write-through, for the fields
 * other than the `agenta_tools` entry and the connection policy (those are in
 * `approvalGrantTarget.test.ts`).
 *
 * A gateway entry (canonical or legacy slug), a custom function entry and a `type: "platform"`
 * entry carry a per-tool `permission`. Any other harness tool gets a rule in
 * `harness.permissions`, under the gate name the runner matches. The gates that get no box are in
 * `approvalGrantTarget.test.ts`. Runs under @agenta/entity-ui's own vitest runner.
 */
import {describe, expect, it} from "vitest"

import {
    findGrantTarget,
    grantTargetAllowed,
    readHarnessAllowList,
    withGrantTargetAllowed,
    type GrantTarget,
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

const target = (parameters: unknown, toolName: string) => findGrantTarget(parameters, {toolName})

describe("a tool entry's own permission", () => {
    it("matches a canonical gateway entry by its {provider,integration,action,connection} identity", () => {
        expect(target(wrap([canonicalGateway()]), GATEWAY_SLUG)).toEqual({
            kind: "entryPermission",
            toolName: GATEWAY_SLUG,
        })
    })

    it("matches a legacy gateway function-name slug", () => {
        expect(target(wrap([legacyGateway()]), GATEWAY_SLUG)?.kind).toBe("entryPermission")
    })

    it("matches a custom function tool by function.name", () => {
        expect(target(wrap([customFn("get_weather")]), "get_weather")?.kind).toBe("entryPermission")
    })

    it("reports the current permission", () => {
        const allowed = wrap([canonicalGateway({permission: "allow"})])
        expect(grantTargetAllowed(allowed, target(allowed, GATEWAY_SLUG)!)).toBe(true)
        const asking = wrap([canonicalGateway()])
        expect(grantTargetAllowed(asking, target(asking, GATEWAY_SLUG)!)).toBe(false)
    })

    it("matches a platform entry by its op, under any harness wrapper", () => {
        const params = wrap([{type: "platform", op: "commit_revision", permission: "ask"}])
        expect(target(params, "commit_revision")?.kind).toBe("entryPermission")
        expect(target(params, "mcp.agenta-tools.commit_revision")?.kind).toBe("entryPermission")
    })

    it("sets permission on the matched entry and leaves the others untouched", () => {
        const other = customFn("keep_me")
        const params = wrap([canonicalGateway(), other])
        const next = withGrantTargetAllowed(params, target(params, GATEWAY_SLUG)!, true) as {
            agent: {tools: Record<string, unknown>[]}
        }
        expect(next.agent.tools[0].permission).toBe("allow")
        expect(next.agent.tools[1]).toEqual(other)
    })

    it("revokes to ask", () => {
        const params = wrap([canonicalGateway({permission: "allow"})])
        const next = withGrantTargetAllowed(params, target(params, GATEWAY_SLUG)!, false) as {
            agent: {tools: Record<string, unknown>[]}
        }
        expect(next.agent.tools[0].permission).toBe("ask")
    })

    it("writes nothing for a target whose entry is gone", () => {
        const gone: GrantTarget = {kind: "entryPermission", toolName: GATEWAY_SLUG}
        expect(withGrantTargetAllowed(wrap([]), gone, true)).toBeNull()
    })

    it("does not mutate the input parameters", () => {
        const params = wrap([canonicalGateway()])
        const snapshot = JSON.stringify(params)
        withGrantTargetAllowed(params, target(params, GATEWAY_SLUG)!, true)
        expect(JSON.stringify(params)).toBe(snapshot)
    })

    it("supports a bare template (no agent wrapper)", () => {
        const bare = {tools: [canonicalGateway()]}
        const next = withGrantTargetAllowed(bare, target(bare, GATEWAY_SLUG)!, true) as {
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

const harnessTarget = (parameters: unknown, toolName: string) => {
    const found = target(parameters, toolName)
    return found?.kind === "harnessRule" ? found : null
}

const allowList = (parameters: unknown) => readHarnessAllowList(parameters)

describe("a harness rule", () => {
    // The runner matches `pattern === gate.toolName`, and the card shows that exact string
    // (stamped as `resolvedName`). Canonicalizing an arbitrary gate would silently never match.
    it("keys a non-builtin gate VERBATIM", () => {
        expect(harnessTarget(wrapHarness(), "Terminal")?.pattern).toBe("Terminal")
        expect(harnessTarget(wrapHarness(), "terminal")?.pattern).toBe("terminal")
        expect(harnessTarget(wrapHarness(), "get_weather")?.pattern).toBe("get_weather")
    })

    // A built-in gate reaches the card lower-cased (the frame's part is `tool-bash`), and the
    // runner folds case for exactly these seven, so the rule is written the way the editor shows it.
    it("writes a Pi built-in under its canonical name", () => {
        expect(harnessTarget(wrapHarness(), "bash")?.pattern).toBe("Bash")
        expect(harnessTarget(wrapHarness(), "Bash")?.pattern).toBe("Bash")
        expect(harnessTarget(wrapHarness(), "write")?.pattern).toBe("Write")
        expect(harnessTarget(wrapHarness(), "LS")?.pattern).toBe("Ls")
    })

    it("reports allowed when the pattern is in harness.permissions.allow", () => {
        const params = wrapHarness({allow: ["Terminal"]})
        expect(grantTargetAllowed(params, harnessTarget(params, "Terminal")!)).toBe(true)
        expect(allowList(params)).toEqual(["Terminal"])
    })

    it("reads a hand-typed built-in rule case-insensitively, as the runner matches it", () => {
        const bash = wrapHarness({allow: ["bash"]})
        expect(grantTargetAllowed(bash, harnessTarget(bash, "Bash")!)).toBe(true)
        // Only the seven built-in names fold; every other rule stays case-significant.
        const terminal = wrapHarness({allow: ["terminal"]})
        expect(grantTargetAllowed(terminal, harnessTarget(terminal, "Terminal")!)).toBe(false)
    })

    it("does not report allowed while a higher-ranked ask or deny rule matches", () => {
        const ask = wrapHarness({allow: ["Bash"], ask: ["Bash"]})
        expect(grantTargetAllowed(ask, harnessTarget(ask, "Bash")!)).toBe(false)
        const deny = wrapHarness({allow: ["Bash"], deny: ["bash"]})
        expect(grantTargetAllowed(deny, harnessTarget(deny, "Bash")!)).toBe(false)
    })

    it("adds the pattern to harness.permissions.allow (creating the slice)", () => {
        const params = wrapHarness()
        expect(
            allowList(withGrantTargetAllowed(params, harnessTarget(params, "Terminal")!, true)),
        ).toEqual(["Terminal"])
    })

    it("is idempotent, and adds no case-variant duplicate beside a hand-typed rule", () => {
        const params = wrapHarness({allow: ["bash"]})
        expect(
            allowList(withGrantTargetAllowed(params, harnessTarget(params, "Bash")!, true)),
        ).toEqual(["bash"])
    })

    it("removes the pattern when revoked, preserving other entries", () => {
        const params = wrapHarness({allow: ["bash", "Terminal"]})
        expect(
            allowList(withGrantTargetAllowed(params, harnessTarget(params, "bash")!, false)),
        ).toEqual(["Terminal"])
    })

    it("revoke restores the ask rule a grant removed", () => {
        const params = wrapHarness({allow: [], ask: ["Bash", "Write"]})
        const target = harnessTarget(params, "Bash")!
        const granted = withGrantTargetAllowed(params, target, true)
        const revoked = withGrantTargetAllowed(granted, target, false) as {
            agent: {harness: {permissions: {allow: string[]; ask: string[]}}}
        }
        expect(revoked.agent.harness.permissions.allow).toEqual([])
        expect(revoked.agent.harness.permissions.ask).toEqual(["Write", "Bash"])
        expect(grantTargetAllowed(revoked, target)).toBe(false)
    })

    it("preserves other permission keys (e.g. default_mode)", () => {
        const params = wrapHarness({default_mode: "default"})
        const next = withGrantTargetAllowed(params, harnessTarget(params, "Bash")!, true) as {
            agent: {harness: {permissions: Record<string, unknown>}}
        }
        expect(next.agent.harness.permissions.default_mode).toBe("default")
        expect(next.agent.harness.permissions.allow).toEqual(["Bash"])
    })

    it("clears the pattern from ask and deny, which outrank allow at the runner", () => {
        const params = wrapHarness({allow: [], ask: ["Bash", "Write"], deny: ["bash"]})
        const next = withGrantTargetAllowed(params, harnessTarget(params, "Bash")!, true) as {
            agent: {harness: {permissions: {allow: string[]; ask: string[]; deny: string[]}}}
        }
        const permissions = next.agent.harness.permissions
        expect(permissions.allow).toEqual(["Bash"])
        expect(permissions.ask).toEqual(["Write"])
        expect(permissions.deny).toEqual([])
    })

    it("does not mutate the input parameters", () => {
        const params = wrapHarness({allow: ["Terminal"]})
        const snapshot = JSON.stringify(params)
        withGrantTargetAllowed(params, harnessTarget(params, "bash")!, true)
        expect(JSON.stringify(params)).toBe(snapshot)
    })
})
