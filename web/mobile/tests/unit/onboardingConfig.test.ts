import type {ToolConnection} from "@agenta/entities/gatewayTool"
import {parseGatewayConnection} from "@agenta/entity-ui/tool-utils"
import {describe, expect, it} from "vitest"

import {onboardingConfiguration} from "@/features/onboarding/onboardingConfig"

const connected = (id: string, integration = "github", slug: string | null = id) =>
    ({
        id,
        slug,
        provider_key: "composio",
        integration_key: integration,
        flags: {is_active: true, is_valid: true},
    }) as ToolConnection

const write = (
    configuration: Record<string, unknown>,
    connections: ToolConnection[],
    apps: string[] = ["github", "slack"],
) => onboardingConfiguration(configuration, {apps, connections})

describe("onboarding agent configuration", () => {
    it("adds the chosen apps where the agent runner reads its tools", () => {
        const base = {agent: {llm: "model", tools: [{type: "custom"}]}, unrelated: "keep"}
        const result = write(base, [connected("gh"), connected("sl", "slack")])
        const agent = result.agent as {tools: unknown[]; llm: string}
        expect(agent.llm).toBe("model")
        expect(result.unrelated).toBe("keep")
        expect(agent.tools).toHaveLength(3)
        expect(parseGatewayConnection(agent.tools[1])).toEqual({
            provider: "composio",
            integration: "github",
            connection: "gh",
            permissions: {default: "allow", tools: {}},
        })
        expect(base.agent.tools).toHaveLength(1)
    })

    it("keeps the default tools on the draft and leaves unchosen apps out", () => {
        const search = {
            type: "gateway_connection",
            connection: {provider: "composio", integration: "composio_search", slug: "search"},
            policy: {permissions: {default: "allow", tools: {}}},
        }
        const tools = write({tools: [search]}, [connected("gh")], []).tools as unknown[]
        expect(tools).toEqual([search])
    })

    it("replaces earlier gateway tools on retry and never duplicates an integration", () => {
        const first = write({}, [connected("one"), connected("two")])
        expect(first.tools).toHaveLength(1)
        expect(write(first, []).tools).toEqual([])
    })

    it("leaves out revoked, invalid, and incomplete connections", () => {
        const unusable = [
            {...connected("revoked"), flags: {is_active: false, is_valid: true}},
            {...connected("invalid"), flags: {is_active: true, is_valid: false}},
            connected("no-slug", "github", null),
            {...connected("no-provider"), provider_key: null},
        ] as ToolConnection[]
        expect(write({}, unusable).tools).toEqual([])
    })
})
