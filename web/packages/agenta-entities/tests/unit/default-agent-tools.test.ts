import {beforeEach, describe, expect, it, vi} from "vitest"

const {queryMock, createMock} = vi.hoisted(() => ({queryMock: vi.fn(), createMock: vi.fn()}))

vi.mock("../../src/gatewayTool/api", () => ({
    queryToolConnections: queryMock,
    createToolConnection: createMock,
}))
vi.mock("@agenta/shared/api", () => ({
    getHostQueryClient: () => ({invalidateQueries: vi.fn()}),
}))

import type {ToolConnection} from "../../src/gatewayTool/core"
import {
    ensureDefaultToolConnections,
    withDefaultAgentTools,
} from "../../src/workflow/state/defaultAgentTools"

const connection = (integration: string, slug: string, usable = true) =>
    ({
        id: slug,
        slug,
        provider_key: "composio",
        integration_key: integration,
        flags: {is_active: usable, is_valid: usable},
    }) as ToolConnection

const entry = (integration: string, slug: string) => ({
    type: "gateway_connection",
    connection: {provider: "composio", integration, slug},
    policy: {permissions: {default: "allow", tools: {}}},
})

describe("ensureDefaultToolConnections", () => {
    beforeEach(() => {
        queryMock.mockReset()
        createMock.mockReset()
    })

    it("connects the default tools a project does not have yet", async () => {
        queryMock.mockResolvedValue({connections: [connection("composio_search", "search")]})
        createMock.mockImplementation(async ({connection: c}) => ({
            connection: connection(c.integration_key, c.slug),
        }))

        const result = await ensureDefaultToolConnections()

        expect(createMock).toHaveBeenCalledTimes(1)
        expect(createMock.mock.calls[0][0].connection).toMatchObject({
            provider_key: "composio",
            integration_key: "browser_tool",
        })
        expect(result.map((item) => item.integration_key)).toEqual([
            "composio_search",
            "browser_tool",
        ])
    })

    it("never duplicates a broken connection and leaves it out", async () => {
        queryMock.mockResolvedValue({
            connections: [
                connection("composio_search", "search", false),
                connection("browser_tool", "browser"),
            ],
        })

        const result = await ensureDefaultToolConnections()

        expect(createMock).not.toHaveBeenCalled()
        expect(result.map((item) => item.slug)).toEqual(["browser"])
    })

    it("shares one call between concurrent mints", async () => {
        queryMock.mockResolvedValue({connections: []})
        createMock.mockImplementation(async ({connection: c}) => ({
            connection: connection(c.integration_key, c.slug),
        }))

        await Promise.all([ensureDefaultToolConnections(), ensureDefaultToolConnections()])

        expect(queryMock).toHaveBeenCalledTimes(1)
        expect(createMock).toHaveBeenCalledTimes(2)
    })

    it("skips a tool whose connect fails", async () => {
        queryMock.mockResolvedValue({connections: []})
        createMock.mockRejectedValue(new Error("no permission"))

        expect(await ensureDefaultToolConnections()).toEqual([])
    })

    it("gives up on a slow tools service instead of holding up the create", async () => {
        vi.useFakeTimers()
        queryMock.mockReturnValue(new Promise(() => undefined))
        const result = ensureDefaultToolConnections()
        await vi.advanceTimersByTimeAsync(3000)
        expect(await result).toEqual([])
        vi.useRealTimers()

        // The hung call no longer blocks the next mint.
        queryMock.mockResolvedValue({connections: [connection("browser_tool", "browser")]})
        createMock.mockResolvedValue(undefined)
        expect((await ensureDefaultToolConnections()).map((item) => item.slug)).toEqual(["browser"])
    })

    it("never repeats a create that is still running after the timeout", async () => {
        vi.useFakeTimers()
        queryMock.mockResolvedValue({connections: []})
        createMock.mockReset()
        createMock.mockReturnValue(new Promise(() => undefined))
        const first = ensureDefaultToolConnections()
        await vi.advanceTimersByTimeAsync(3000)
        expect(await first).toEqual([])

        const retry = ensureDefaultToolConnections()
        await vi.advanceTimersByTimeAsync(3000)
        expect(await retry).toEqual([])
        vi.useRealTimers()

        // One create per tool, though two mints ran.
        expect(createMock).toHaveBeenCalledTimes(2)
    })
})

describe("withDefaultAgentTools", () => {
    it("adds the default tools next to the agent's own tools", () => {
        const builtin = {type: "builtin", name: "read"}
        const agent = {llm: {model: "x"}, tools: [builtin]}

        const result = withDefaultAgentTools(agent, [
            connection("composio_search", "search"),
            connection("browser_tool", "browser"),
        ])

        expect(result.tools).toEqual([
            builtin,
            entry("composio_search", "search"),
            entry("browser_tool", "browser"),
        ])
        expect(agent.tools).toHaveLength(1)
    })

    it("keeps an existing entry and ignores other integrations", () => {
        const existing = entry("composio_search", "mine")
        const result = withDefaultAgentTools({tools: [existing]}, [
            connection("composio_search", "search"),
            connection("github", "gh"),
        ])

        expect(result.tools).toEqual([existing])
    })
})
