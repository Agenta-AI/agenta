/** The subagent summary: one line per app, and a permission only when its accounts agree. */
import {describe, expect, it} from "vitest"

import {integrationSummaries} from "../../src/DrillInView/bridges/useWorkflowReferenceBridge"
import {integrationPermissionSummary} from "../../src/DrillInView/SchemaControls/integrationPolicy"
import {
    buildGatewayConnectionEntry,
    buildIntegrationRows,
    type GatewayPermission,
} from "../../src/DrillInView/SchemaControls/toolUtils"

const gmail = (account: string, permission: GatewayPermission) =>
    buildGatewayConnectionEntry({
        provider: "composio",
        integration: "gmail",
        account,
        connection: `gmail-${account}`,
        permissions: {default: permission, tools: {}},
    })

const label = (permission: GatewayPermission) =>
    integrationPermissionSummary({default: permission, tools: {}}).label

describe("integrationSummaries", () => {
    it("names the permission the accounts of an app share", () => {
        const rows = buildIntegrationRows([gmail("work", "allow"), gmail("me", "allow")])
        expect(integrationSummaries(rows)).toEqual([{key: "gmail", permission: label("allow")}])
    })

    it("skips a legacy row beside the accounts, even when it comes first", () => {
        const legacy = {
            type: "function",
            function: {name: "tools__composio__gmail__SEND__gmail-work"},
        }
        const rows = buildIntegrationRows([legacy, gmail("work", "allow"), gmail("me", "allow")])
        expect(rows[0].entry).toBeNull()
        expect(integrationSummaries(rows)).toEqual([{key: "gmail", permission: label("allow")}])
    })

    it("names none when the accounts grant different permissions", () => {
        const rows = buildIntegrationRows([gmail("work", "allow"), gmail("me", "ask")])
        expect(integrationSummaries(rows)).toEqual([{key: "gmail", permission: undefined}])
    })
})
