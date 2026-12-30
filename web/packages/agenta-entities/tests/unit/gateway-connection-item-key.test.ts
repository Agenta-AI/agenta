import {describe, expect, it} from "vitest"

import {
    gatewayConnectionItemKey,
    unnamedGatewayAccounts,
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

describe("unnamedGatewayAccounts", () => {
    it("is false for one entry without a name (agents saved before accounts)", () => {
        expect(unnamedGatewayAccounts([entry("gmail"), entry("slack")]).size).toBe(0)
    })

    it("is true for an entry without a name beside another of its integration", () => {
        expect([...unnamedGatewayAccounts([entry("gmail", "work"), entry("gmail")])]).toEqual([1])
    })

    it("is false once every entry of the integration has a name", () => {
        expect(unnamedGatewayAccounts([entry("gmail", "work"), entry("gmail", "me")]).size).toBe(0)
        expect(unnamedGatewayAccounts(undefined).size).toBe(0)
    })
})
