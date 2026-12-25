import {describe, expect, it} from "vitest"

import {buildMcpAgentItem} from "../../src/DrillInView/SchemaControls/agentTemplate/mcpRail"

describe("what adding a connection writes onto the agent", () => {
    // Absence is the "Follow agent policy" preset; "allow" would let unseen tools run unapproved.
    it("writes no server permission at all", () => {
        const item = buildMcpAgentItem({slug: "linear", name: "Linear"})

        const policy = item.policy as Record<string, unknown>
        expect("permission" in policy).toBe(false)
        expect("new_tool_permission" in policy).toBe(false)
        expect("tool_permissions" in policy).toBe(false)
        expect(policy.tools).toEqual({mode: "all"})
    })

    it("freezes the tool prefix from the connection's name, not its slug", () => {
        expect(buildMcpAgentItem({slug: "linear-prod", name: "Linear Prod"}).name).toBe(
            "Linear_Prod",
        )
        expect(buildMcpAgentItem({slug: "acme", name: ""}).name).toBe("acme")
    })

    it("points at the connection by slug, in the namespace an agent reference names", () => {
        expect(buildMcpAgentItem({slug: "linear", name: "Linear"}).connection).toEqual({
            type: "gateway",
            namespace: "custom",
            slug: "linear",
        })
    })
})
