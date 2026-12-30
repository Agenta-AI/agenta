/**
 * Unit tests for the object-level connected-app ("gateway") tool parser and its stable identity.
 *
 * Connected-app tools exist in two equivalent encodings — a canonical {type:"gateway", ...} object
 * (SDK/agent-authored) and a legacy OpenAI function tool whose function.name is the
 * tools__provider__integration__action__connection slug (UI-authored). parseGatewayTool normalizes
 * both into one view so the playground renders them identically. Runs under @agenta/entity-ui's own
 * vitest runner.
 */
import {describe, expect, it} from "vitest"

import {describeTool} from "../../src/DrillInView/SchemaControls/agentTemplate/itemDescriptors"
import {gatewayToolIdentity, parseGatewayTool} from "../../src/DrillInView/SchemaControls/toolUtils"

const legacyTool = (name: string, extra: Record<string, unknown> = {}) => ({
    type: "function",
    function: {name},
    ...extra,
})

describe("parseGatewayTool", () => {
    it("reads a canonical object into fields with encoding:canonical", () => {
        const view = parseGatewayTool({
            type: "gateway",
            provider: "composio",
            integration: "slack",
            action: "OPEN_DM",
            connection: "slack-pnt",
            permission: "allow",
        })
        expect(view).toEqual({
            provider: "composio",
            integration: "slack",
            action: "OPEN_DM",
            connection: "slack-pnt",
            encoding: "canonical",
            permission: "allow",
        })
    })

    it("defaults provider to composio when absent on a canonical object", () => {
        const view = parseGatewayTool({
            type: "gateway",
            integration: "slack",
            action: "OPEN_DM",
            connection: "c",
        })
        expect(view?.provider).toBe("composio")
        expect(view?.encoding).toBe("canonical")
    })

    it("returns null when a canonical object is missing integration/action/connection", () => {
        expect(parseGatewayTool({type: "gateway", action: "OPEN_DM", connection: "c"})).toBeNull()
        expect(
            parseGatewayTool({type: "gateway", integration: "slack", connection: "c"}),
        ).toBeNull()
        expect(
            parseGatewayTool({type: "gateway", integration: "slack", action: "OPEN_DM"}),
        ).toBeNull()
    })

    it("reads a legacy function-name tool into fields with encoding:legacy", () => {
        const view = parseGatewayTool(legacyTool("tools__composio__slack__OPEN_DM__slack-pnt"))
        expect(view).toEqual({
            provider: "composio",
            integration: "slack",
            action: "OPEN_DM",
            connection: "slack-pnt",
            encoding: "legacy",
            permission: undefined,
        })
    })

    it("reads permission from the top level on a legacy tool", () => {
        const view = parseGatewayTool(
            legacyTool("tools__composio__slack__OPEN_DM__slack-pnt", {permission: "ask"}),
        )
        expect(view?.permission).toBe("ask")
        expect(view?.encoding).toBe("legacy")
    })

    it("returns null for non-gateway and junk inputs", () => {
        expect(parseGatewayTool(legacyTool("get_weather"))).toBeNull()
        expect(parseGatewayTool({type: "web_search_preview"})).toBeNull()
        expect(parseGatewayTool({type: "reference", slug: "wf"})).toBeNull()
        expect(parseGatewayTool(null)).toBeNull()
        expect(parseGatewayTool(undefined)).toBeNull()
        expect(parseGatewayTool([])).toBeNull()
        expect(parseGatewayTool("tools__composio__slack__OPEN_DM__c")).toBeNull()
        expect(parseGatewayTool(42)).toBeNull()
    })
})

describe("gatewayToolIdentity", () => {
    const canonical = {
        type: "gateway",
        provider: "composio",
        integration: "slack",
        action: "OPEN_DM",
        connection: "slack-pnt",
    }
    const legacy = legacyTool("tools__composio__slack__OPEN_DM__slack-pnt")

    it("gives the same identity for both encodings of the same tool", () => {
        const a = gatewayToolIdentity(parseGatewayTool(canonical)!)
        const b = gatewayToolIdentity(parseGatewayTool(legacy)!)
        expect(a).toBe(b)
    })

    it("differs when the connection or action differs", () => {
        const base = gatewayToolIdentity(parseGatewayTool(canonical)!)
        const otherConn = gatewayToolIdentity(
            parseGatewayTool({...canonical, connection: "slack-other"})!,
        )
        const otherAction = gatewayToolIdentity(
            parseGatewayTool({...canonical, action: "CLOSE_DM"})!,
        )
        expect(otherConn).not.toBe(base)
        expect(otherAction).not.toBe(base)
    })

    it("ignores permission — identity is policy-independent", () => {
        const allow = gatewayToolIdentity(parseGatewayTool({...canonical, permission: "allow"})!)
        const ask = gatewayToolIdentity(parseGatewayTool({...canonical, permission: "ask"})!)
        expect(allow).toBe(ask)
    })

    it("does not collide when a connection slug contains a dot", () => {
        // "slack.prod" as the connection must not be split into a differently-shaped identity.
        const dotted = gatewayToolIdentity(
            parseGatewayTool({...canonical, connection: "slack.prod"})!,
        )
        const shifted = gatewayToolIdentity(
            parseGatewayTool({...canonical, action: "OPEN_DM.slack", connection: "prod"})!,
        )
        expect(dotted).not.toBe(shifted)
    })
})

describe("describeTool on a canonical gateway object", () => {
    const descriptor = describeTool({
        type: "gateway",
        integration: "slack",
        action: "OPEN_DM",
        connection: "c",
    })

    it("humanizes the action into a readable name", () => {
        expect(descriptor.name.toLowerCase()).toBe("open dm")
        expect(descriptor.name).not.toBe("OPEN_DM")
    })

    it("tags the integration, not built-in", () => {
        expect(descriptor.tags).toContain("slack")
        expect(descriptor.tags).not.toContain("built-in")
    })
})
