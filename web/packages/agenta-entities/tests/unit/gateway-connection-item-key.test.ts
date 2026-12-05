import {describe, expect, it} from "vitest"

import {
    gatewayConnectionItemKey,
    hasUnnamedGatewayAccount,
    parseGatewayConnectionItemKey,
} from "../../src/workflow/commitDiff"

const entry = (integration: string, account?: string) => ({
    type: "gateway_connection",
    ...(account ? {account} : {}),
    connection: {provider: "composio", integration, slug: `${integration}-${account ?? "main"}`},
})

describe("gateway_connection item key", () => {
    it("parses what it builds, with and without an account", () => {
        const plain = {provider: "composio", integration: "gmail"}
        const named = {...plain, account: "work"}
        expect(parseGatewayConnectionItemKey(gatewayConnectionItemKey(plain))).toEqual(plain)
        expect(parseGatewayConnectionItemKey(gatewayConnectionItemKey(named))).toEqual(named)
    })

    it("refuses a key that is not an entry's", () => {
        expect(parseGatewayConnectionItemKey("gateway:composio:gmail")).toBeNull()
        expect(parseGatewayConnectionItemKey("gateway_connection:composio")).toBeNull()
        expect(parseGatewayConnectionItemKey("gateway_connection:composio:gmail:a:b")).toBeNull()
    })
})

describe("hasUnnamedGatewayAccount", () => {
    it("is false for one entry without a name (agents saved before accounts)", () => {
        expect(hasUnnamedGatewayAccount([entry("gmail"), entry("slack")])).toBe(false)
    })

    it("is true for an entry without a name beside another of its integration", () => {
        expect(hasUnnamedGatewayAccount([entry("gmail", "work"), entry("gmail")])).toBe(true)
    })

    it("is false once every entry of the integration has a name", () => {
        expect(hasUnnamedGatewayAccount([entry("gmail", "work"), entry("gmail", "me")])).toBe(false)
        expect(hasUnnamedGatewayAccount(undefined)).toBe(false)
    })
})
