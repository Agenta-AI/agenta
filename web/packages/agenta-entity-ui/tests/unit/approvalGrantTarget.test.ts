/**
 * The approval card's "Always auto-approve" writes the field the runner reads (spec
 * `agent-approval-rules`, requirement "The checkbox writes the field the runner reads").
 *
 * Each case is one scenario of the spec that the web owns: the gate as the card receives it, the
 * field `findGrantTarget` picks, and what `withGrantTargetAllowed` writes there. The runner ranks a tool's
 * own permission above any harness rule, so a write to the wrong field leaves the tool asking.
 */
import {describe, expect, it} from "vitest"

import {
    findGrantTarget,
    grantTargetAllowed,
    readHarnessAllowList,
    withGrantTargetAllowed,
} from "../../src/DrillInView/SchemaControls/toolPermission"

type Params = Record<string, unknown>

const agentWith = (tools: unknown[], harness: Params = {permissions: {allow: []}}): Params => ({
    agent: {tools, harness},
})

const agentaEntry = (tools: Record<string, "allow" | "ask">) => ({type: "agenta_tools", tools})

const toolsOf = (parameters: Params | null) =>
    ((parameters?.agent as Params).tools ?? []) as Record<string, unknown>[]

const agentaMapOf = (parameters: Params | null) =>
    toolsOf(parameters).find((tool) => tool.type === "agenta_tools")?.tools

const grant = (parameters: Params, toolName: string, input?: unknown) => {
    const target = findGrantTarget(parameters, {toolName, input})
    expect(target).not.toBeNull()
    return withGrantTargetAllowed(parameters, target!, true)
}

describe("an Agenta tool on any harness", () => {
    const config = agentWith([agentaEntry({start_session: "ask", get_current_session: "allow"})])

    // Pi sends the bare name, Claude `mcp__agenta-tools__<op>`, Codex `mcp.agenta-tools.<op>`.
    for (const toolName of [
        "start_session",
        "mcp__agenta-tools__start_session",
        "mcp.agenta-tools.start_session",
    ]) {
        it(`${toolName}: writes start_session: allow into agenta_tools, and no harness rule`, () => {
            expect(findGrantTarget(config, {toolName})).toEqual({
                kind: "agentaToolsEntry",
                op: "start_session",
            })
            const next = grant(config, toolName)
            expect(agentaMapOf(next)).toEqual({
                start_session: "allow",
                get_current_session: "allow",
            })
            expect(readHarnessAllowList(next)).toEqual([])
        })
    }

    it("reports a tool already allowed, so the card hides the box", () => {
        const target = findGrantTarget(config, {toolName: "get_current_session"})!
        expect(grantTargetAllowed(config, target)).toBe(true)
        expect(
            grantTargetAllowed(config, findGrantTarget(config, {toolName: "start_session"})!),
        ).toBe(false)
    })

    it("revokes with the exact inverse: the tool asks again", () => {
        const target = findGrantTarget(config, {toolName: "start_session"})!
        const granted = withGrantTargetAllowed(config, target, true)
        const revoked = withGrantTargetAllowed(granted, target, false)
        expect(agentaMapOf(revoked)).toEqual({start_session: "ask", get_current_session: "allow"})
    })

    it("never turns on an Agenta tool the entry does not hold", () => {
        const next = withGrantTargetAllowed(
            config,
            {kind: "agentaToolsEntry", op: "commit_revision"},
            true,
        )
        expect(next).toBeNull()
    })

    it("an explicit platform entry for the op wins over the agenta_tools key, as the resolver", () => {
        // The SDK keeps the platform entry and adds no tool for the key, so its permission is read.
        const config = agentWith([
            agentaEntry({start_session: "ask"}),
            {type: "platform", op: "start_session", permission: "ask"},
        ])
        const target = findGrantTarget(config, {toolName: "mcp__agenta-tools__start_session"})
        expect(target).toEqual({
            kind: "entryPermission",
            toolName: "mcp__agenta-tools__start_session",
        })
        const next = withGrantTargetAllowed(config, target!, true)
        expect(toolsOf(next)[1].permission).toBe("allow")
        expect(agentaMapOf(next)).toEqual({start_session: "ask"})
        expect(grantTargetAllowed(next, target!)).toBe(true)
    })

    it("covers a builder-only op of the builder's entry the same way", () => {
        const builder = agentWith([agentaEntry({create_agent: "ask", start_session: "ask"})])
        expect(agentaMapOf(grant(builder, "__ag__create_agent"))).toEqual({
            create_agent: "allow",
            start_session: "ask",
        })
    })
})

describe("the builder's own configuration", () => {
    // The shape the API serves for the builder (`_builder_agent_parameters`): one `agenta_tools`
    // entry, then the inline client tools.
    const builder = agentWith(
        [
            agentaEntry({
                create_agent: "ask",
                update_schedule: "ask",
                write_drive: "ask",
                create_agent_schedule: "ask",
                create_agent_subscription: "ask",
                list_agents: "allow",
            }),
            {type: "function", function: {name: "request_input"}},
            {type: "function", function: {name: "request_connection"}},
            {type: "function", function: {name: "request_secret"}},
        ],
        {kind: "claude"},
    )

    // Pi sends the bare op, Claude `mcp__agenta-tools__<op>` (the runner's gate name).
    for (const toolName of ["create_agent_schedule", "mcp__agenta-tools__create_agent_schedule"]) {
        it(`${toolName}: a box that writes create_agent_schedule: allow`, () => {
            const target = findGrantTarget(builder, {
                toolName,
                input: {agent: "echo-bot", data: {schedule: "0 9 * * *"}},
            })
            expect(target).toEqual({kind: "agentaToolsEntry", op: "create_agent_schedule"})
            expect(grantTargetAllowed(builder, target!)).toBe(false)
            const next = withGrantTargetAllowed(builder, target!, true)
            expect(agentaMapOf(next)?.create_agent_schedule).toBe("allow")
        })
    }
})

describe("a tool that always asked before", () => {
    it("commit_revision gets a field: the agenta_tools entry", () => {
        const config = agentWith([agentaEntry({commit_revision: "ask"})])
        expect(findGrantTarget(config, {toolName: "commit_revision"})).toEqual({
            kind: "agentaToolsEntry",
            op: "commit_revision",
        })
    })
})

describe("a gateway tool", () => {
    const connection = (extra: Params = {}) => ({
        type: "gateway_connection",
        connection: {provider: "composio", integration: "github", slug: "gh-main"},
        policy: {permissions: {default: "ask", tools: {GET_ISSUE: "allow"}}},
        ...extra,
    })
    // The runner's resolved integration and configured key, as the approval carries them.
    const resolved = (toolKey: string, account?: string) => ({
        integration: "github",
        toolKey,
        ...(account ? {account} : {}),
    })
    const runTool = (input: Params, gatewayTool = resolved(String(input.tool))) => ({
        toolName: "run_tool",
        input,
        gatewayTool,
    })

    it("run_tool: sets the tool's permission in its connection policy, and keeps the others", () => {
        const config = agentWith([connection()])
        const gate = runTool({integration: "github", tool: "CREATE_ISSUE", arguments: {}})
        const found = findGrantTarget(config, gate)
        expect(found).toEqual({
            kind: "connectionPolicy",
            integration: "github",
            toolKey: "CREATE_ISSUE",
        })
        const next = withGrantTargetAllowed(config, found!, true)
        expect((toolsOf(next)[0].policy as Params).permissions).toEqual({
            default: "ask",
            tools: {GET_ISSUE: "allow", CREATE_ISSUE: "allow"},
        })
    })

    it("run_tool under Claude's wrapper resolves the same way", () => {
        const config = agentWith([connection()])
        const gate = {
            ...runTool({integration: "github", tool: "CREATE_ISSUE", arguments: {}}),
            toolName: "mcp__agenta-tools__run_tool",
        }
        expect(findGrantTarget(config, gate)).toEqual({
            kind: "connectionPolicy",
            integration: "github",
            toolKey: "CREATE_ISSUE",
        })
    })

    it("an empty override map and a prefixed action id: saves under the runner's key", () => {
        // The model passed GITHUB_GET_ISSUE; the runner resolved it to GET_ISSUE, the key the SDK
        // compiler reads. Saving the model's id would leave the tool asking.
        const config = agentWith([connection({policy: {permissions: {default: "ask", tools: {}}}})])
        const gate = runTool(
            {integration: "github", tool: "GITHUB_GET_ISSUE", arguments: {}},
            resolved("GET_ISSUE"),
        )
        const found = findGrantTarget(config, gate)
        expect(found).toEqual({
            kind: "connectionPolicy",
            integration: "github",
            toolKey: "GET_ISSUE",
        })
        expect(grantTargetAllowed(config, found!)).toBe(false)
        const next = withGrantTargetAllowed(config, found!, true)
        expect((toolsOf(next)[0].policy as Params).permissions).toEqual({
            default: "ask",
            tools: {GET_ISSUE: "allow"},
        })
        expect(grantTargetAllowed(next, found!)).toBe(true)
    })

    it("run_tool without the runner's key gets no box: the key is never guessed", () => {
        const config = agentWith([connection()])
        const gate = {
            toolName: "run_tool",
            input: {integration: "github", tool: "CREATE_ISSUE", arguments: {}},
        }
        expect(findGrantTarget(config, gate)).toBeNull()
    })

    it("run_tool picks the account entry the runner names, and none when it names none", () => {
        const config = agentWith([
            connection({account: "work"}),
            connection({
                account: "home",
                connection: {provider: "composio", integration: "github", slug: "gh-home"},
            }),
        ])
        // The account comes from the runner, not from the model's input.
        const named = runTool(
            {integration: "github", account: "work", tool: "CREATE_ISSUE", arguments: {}},
            resolved("CREATE_ISSUE", "home"),
        )
        const next = withGrantTargetAllowed(config, findGrantTarget(config, named)!, true)
        expect((toolsOf(next)[0].policy as Params).permissions).toEqual({
            default: "ask",
            tools: {GET_ISSUE: "allow"},
        })
        expect((toolsOf(next)[1].policy as Params).permissions).toEqual({
            default: "ask",
            tools: {GET_ISSUE: "allow", CREATE_ISSUE: "allow"},
        })
        const unnamed = runTool({integration: "github", tool: "CREATE_ISSUE", arguments: {}})
        expect(findGrantTarget(config, unnamed)).toBeNull()
    })

    it("a legacy gateway entry: sets its permission", () => {
        const slug = "tools__composio__gmail__GMAIL_SEND_EMAIL__conn1"
        const config = agentWith([{type: "function", function: {name: slug}, permission: "ask"}])
        expect(findGrantTarget(config, {toolName: slug})).toEqual({
            kind: "entryPermission",
            toolName: slug,
        })
        expect(toolsOf(grant(config, slug))[0].permission).toBe("allow")
    })

    it("a gateway slug no entry matches, and search_tools, get no box", () => {
        const config = agentWith([connection()])
        expect(
            findGrantTarget(config, {toolName: "tools__composio__gmail__GMAIL_SEND_EMAIL__conn1"}),
        ).toBeNull()
        expect(findGrantTarget(config, {toolName: "search_tools"})).toBeNull()
    })
})

describe("a custom function tool", () => {
    it("sets the permission on its entry", () => {
        const config = agentWith([{type: "function", function: {name: "get_weather"}}])
        expect(findGrantTarget(config, {toolName: "get_weather"})).toEqual({
            kind: "entryPermission",
            toolName: "get_weather",
        })
        expect(toolsOf(grant(config, "get_weather"))[0].permission).toBe("allow")
    })
})

describe("a harness tool", () => {
    it("bash: harness.permissions.allow holds Bash, as before", () => {
        const config = agentWith([agentaEntry({start_session: "ask"})])
        expect(findGrantTarget(config, {toolName: "bash"})).toEqual({
            kind: "harnessRule",
            pattern: "Bash",
        })
        expect(readHarnessAllowList(grant(config, "bash"))).toEqual(["Bash"])
    })
})

describe("no checkbox", () => {
    const config = agentWith([agentaEntry({start_session: "ask"})])

    it("a client tool asks for input, not for approval, on every harness", () => {
        for (const toolName of [
            "request_input",
            "request_secret",
            "request_connection",
            "mcp__agenta-tools__request_input",
            "mcp.agenta-tools.request_input",
        ]) {
            expect(findGrantTarget(config, {toolName}), toolName).toBeNull()
        }
    })

    it("an MCP tool stays without a box until the approval names its server and tool", () => {
        expect(findGrantTarget(config, {toolName: "mcp__linear__create_issue"})).toBeNull()
        expect(findGrantTarget(config, {toolName: "mcp.linear.create_issue"})).toBeNull()
    })

    it("an Agenta tool the agent's entry does not hold, bare (Pi) or under a wrapper", () => {
        expect(findGrantTarget(config, {toolName: "commit_revision"})).toBeNull()
        expect(findGrantTarget(config, {toolName: "mcp.agenta-tools.commit_revision"})).toBeNull()
    })

    it("an op we ship that the agent holds nowhere gets no harness rule", () => {
        // On Pi, `commit_revision` arrives bare. With no `agenta_tools` key and no platform entry,
        // its permission is not a rule's: the runner reads the tool's own permission first.
        const empty = agentWith([])
        for (const toolName of ["commit_revision", "create_agent", "search_tools", "run_tool"]) {
            expect(findGrantTarget(empty, {toolName}), toolName).toBeNull()
        }
    })

    it("a reference entry, MCP tools and wrapped names get nothing", () => {
        const withReference = agentWith([{type: "reference", name: "some_workflow"}])
        expect(findGrantTarget(withReference, {toolName: "mcp__linear__x"})).toBeNull()
        expect(findGrantTarget(agentWith([]), {toolName: "__ag__start_session"})).toBeNull()
    })

    it("a missing config or an empty name", () => {
        expect(findGrantTarget(null, {toolName: "get_weather"})).toBeNull()
        expect(findGrantTarget(config, {toolName: ""})).toBeNull()
    })
})

describe("a user MCP tool the approval names (spec: An MCP tool)", () => {
    const agentWithMcps = (mcps: unknown[]): Params => ({agent: {tools: [], mcps}})
    const server = (name: string, policy: Params = {tools: {mode: "all"}}) => ({
        name,
        connection: {type: "gateway", namespace: "custom", slug: name},
        policy,
    })
    const policyOf = (parameters: Params | null, index = 0) =>
        (((parameters?.agent as Params).mcps as Params[])[index].policy ?? {}) as Params
    const gate = (serverName: string, toolName: string) => ({
        toolName: `mcp__${serverName}__${toolName}`,
        mcpTool: {server: serverName, toolName},
    })

    it("grant writes allow under the server's own tool name, revoke writes ask", () => {
        const config = agentWithMcps([
            server("acme__prod", {tools: {mode: "all"}, permission: "ask"}),
            server("acme"),
        ])
        const target = findGrantTarget(config, gate("acme__prod", "delete"))
        expect(target).toEqual({kind: "mcpPolicy", server: "acme__prod", toolName: "delete"})
        expect(grantTargetAllowed(config, target!)).toBe(false)

        const granted = withGrantTargetAllowed(config, target!, true)
        expect(policyOf(granted).tool_permissions).toEqual({delete: "allow"})
        expect(grantTargetAllowed(granted, target!)).toBe(true)
        // Only the matching item changes, and only its policy.
        expect(((granted!.agent as Params).mcps as Params[])[1]).toEqual(server("acme"))
        expect(((granted!.agent as Params).mcps as Params[])[0].connection).toEqual(
            server("acme__prod").connection,
        )

        const revoked = withGrantTargetAllowed(granted, target!, false)
        expect(policyOf(revoked).tool_permissions).toEqual({delete: "ask"})
        expect(grantTargetAllowed(revoked, target!)).toBe(false)
    })

    it("other tools of the server keep their permission when the grant opens the table", () => {
        for (const permission of ["allow", "deny"] as const) {
            const config = agentWithMcps([server("acme", {tools: {mode: "all"}, permission})])
            const target = findGrantTarget(config, gate("acme", "delete"))!
            const policy = policyOf(withGrantTargetAllowed(config, target, true))
            expect(policy.tool_permissions, permission).toEqual({delete: "allow"})
            // An unlisted tool reads `new_tool_permission` once a table exists, never `permission`.
            expect(policy.new_tool_permission, permission).toBe(permission)
            expect(policy.permission, permission).toBe(permission)
        }
    })

    it("a server already under per-tool policy keeps its floor and its other entries", () => {
        const config = agentWithMcps([
            server("acme", {
                permission: "allow",
                tool_permissions: {search: "allow", drop: "deny"},
                new_tool_permission: "ask",
            }),
        ])
        const policy = policyOf(
            withGrantTargetAllowed(config, findGrantTarget(config, gate("acme", "delete"))!, true),
        )
        expect(policy.tool_permissions).toEqual({search: "allow", drop: "deny", delete: "allow"})
        expect(policy.new_tool_permission).toBe("ask")
    })

    it("a server with no permission and no table gets no box, whatever its tools inherit", () => {
        // Regression (PR 8878 review, item 1). With no server policy each tool follows the run's
        // ladder, and two tools can inherit different answers: here the run default allows
        // `search` while a Codex rule asks for `delete`. A first entry would put `search` on the
        // `ask` floor, so no entry is written.
        const config: Params = {
            agent: {
                tools: [],
                mcps: [server("acme")],
                harness: {permissions: {ask: ["mcp.acme.delete"]}},
                runner: {permissions: {default: "allow"}},
            },
        }
        expect(findGrantTarget(config, gate("acme", "delete"))).toBeNull()
        expect(
            withGrantTargetAllowed(
                config,
                {kind: "mcpPolicy", server: "acme", toolName: "delete"},
                true,
            ),
        ).toBeNull()
    })

    it("a server set to ask opens the table on an explicit ask floor", () => {
        const config = agentWithMcps([server("acme", {permission: "ask"})])
        const policy = policyOf(
            withGrantTargetAllowed(config, findGrantTarget(config, gate("acme", "delete"))!, true),
        )
        expect(policy.tool_permissions).toEqual({delete: "allow"})
        expect(policy.new_tool_permission).toBe("ask")
    })

    it("a tool the filter hides gets no box", () => {
        const config = agentWithMcps([
            server("acme", {tools: {mode: "include", names: ["search"]}, permission: "ask"}),
        ])
        expect(findGrantTarget(config, gate("acme", "delete"))).toBeNull()
        expect(findGrantTarget(config, gate("acme", "search"))).not.toBeNull()
    })

    it("an approval without the server and tool, or naming no single server, gets no box", () => {
        const asking = {permission: "ask"}
        const config = agentWithMcps([
            server("acme", asking),
            server("twin", asking),
            server("twin", asking),
        ])
        expect(findGrantTarget(config, {toolName: "mcp__acme__delete"})).toBeNull()
        expect(findGrantTarget(config, gate("other", "delete"))).toBeNull()
        expect(findGrantTarget(config, gate("twin", "delete"))).toBeNull()
    })

    it("a policy in the wire's field names gets no box", () => {
        const config = agentWithMcps([server("acme", {toolPermissions: {delete: "deny"}})])
        expect(findGrantTarget(config, gate("acme", "delete"))).toBeNull()
    })

    it("a server that already allows the tool shows no box", () => {
        const config = agentWithMcps([server("acme", {permission: "allow"})])
        const target = findGrantTarget(config, gate("acme", "delete"))!
        expect(grantTargetAllowed(config, target)).toBe(true)
    })
})
