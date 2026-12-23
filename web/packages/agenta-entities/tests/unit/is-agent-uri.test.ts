import {describe, expect, it} from "vitest"

import {isAgentUri} from "../../src/workflow/core"

describe("isAgentUri", () => {
    it.each([
        "agent",
        "builtin:agent",
        "agenta:builtin:agent",
        "agenta:builtin:agent:latest",
        "agenta:builtin:agent:v0",
    ])("reads %s as the managed agent, as the services do", (uri) => {
        expect(isAgentUri(uri)).toBe(true)
    })

    it.each([
        null,
        undefined,
        "",
        7,
        "chat",
        "agenta:builtin:chat:v0",
        "agenta:builtin:agents:v0",
        "agenta:custom:agent:v0",
        "user:custom:agent:v0",
        "agenta:builtin:agent:v0:extra",
    ])("reads %s as something else", (uri) => {
        expect(isAgentUri(uri)).toBe(false)
    })
})
