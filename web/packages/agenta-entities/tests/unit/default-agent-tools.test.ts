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
import {withDefaultAgentTools} from "../../src/workflow/state/defaultAgentTools"

type Module = typeof import("../../src/workflow/state/defaultAgentTools")
let ensureDefaultToolConnections: Module["ensureDefaultToolConnections"]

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

/** Sets the current project in the default store the module under test reads. */
const useProject = async (projectId: string) => {
    const [{getDefaultStore}, {projectIdAtom}] = await Promise.all([
        import("jotai"),
        import("@agenta/shared/state"),
    ])
    getDefaultStore().set(projectIdAtom, projectId)
}

describe("ensureDefaultToolConnections", () => {
    // A fresh module per test: what a page already tried lives in module state.
    beforeEach(async () => {
        queryMock.mockReset()
        createMock.mockReset()
        vi.resetModules()
        ;({ensureDefaultToolConnections} =
            await import("../../src/workflow/state/defaultAgentTools"))
        await useProject("p1")
    })

    it("connects the default tools a project does not have yet", async () => {
        queryMock.mockResolvedValue({connections: [connection("composio_search", "search")]})
        createMock.mockImplementation(async ({connection: c}) => ({
            connection: connection(c.integration_key, c.slug),
        }))

        const result = await ensureDefaultToolConnections("p1")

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

        const result = await ensureDefaultToolConnections("p1")

        expect(createMock).not.toHaveBeenCalled()
        expect(result.map((item) => item.slug)).toEqual(["browser"])
    })

    it("shares one call between concurrent mints", async () => {
        queryMock.mockResolvedValue({connections: []})
        createMock.mockImplementation(async ({connection: c}) => ({
            connection: connection(c.integration_key, c.slug),
        }))

        await Promise.all([ensureDefaultToolConnections("p1"), ensureDefaultToolConnections("p1")])

        expect(queryMock).toHaveBeenCalledTimes(1)
        expect(createMock).toHaveBeenCalledTimes(2)
    })

    it("skips a tool whose connect fails", async () => {
        queryMock.mockResolvedValue({connections: []})
        createMock.mockRejectedValue(new Error("no permission"))

        expect(await ensureDefaultToolConnections("p1")).toEqual([])
    })

    it("gives up on a slow tools service instead of holding up the create", async () => {
        vi.useFakeTimers()
        queryMock.mockReturnValue(new Promise(() => undefined))
        const result = ensureDefaultToolConnections("p1")
        await vi.advanceTimersByTimeAsync(3000)
        expect(await result).toEqual([])
        vi.useRealTimers()

        // The hung call no longer blocks the next mint.
        queryMock.mockResolvedValue({connections: [connection("browser_tool", "browser")]})
        createMock.mockResolvedValue(undefined)
        expect((await ensureDefaultToolConnections("p1")).map((item) => item.slug)).toEqual([
            "browser",
        ])
    })

    it("never repeats a create that is still running after the timeout", async () => {
        vi.useFakeTimers()
        queryMock.mockResolvedValue({connections: []})
        createMock.mockReset()
        createMock.mockReturnValue(new Promise(() => undefined))
        const first = ensureDefaultToolConnections("p1")
        await vi.advanceTimersByTimeAsync(3000)
        expect(await first).toEqual([])

        const retry = ensureDefaultToolConnections("p1")
        await vi.advanceTimersByTimeAsync(3000)
        expect(await retry).toEqual([])
        vi.useRealTimers()

        // One create per tool, though two mints ran.
        expect(createMock).toHaveBeenCalledTimes(2)
    })

    it("never creates from an old query result after a later mint connected the tools", async () => {
        vi.useFakeTimers()
        let answerLate: (value: {connections: ToolConnection[]}) => void = () => undefined
        queryMock.mockReturnValueOnce(new Promise((resolve) => (answerLate = resolve)))
        const first = ensureDefaultToolConnections("p1")
        await vi.advanceTimersByTimeAsync(3000)
        expect(await first).toEqual([])
        vi.useRealTimers()

        queryMock.mockResolvedValue({connections: []})
        createMock.mockImplementation(async ({connection: c}) => ({
            connection: connection(c.integration_key, c.slug),
        }))
        expect(await ensureDefaultToolConnections("p1")).toHaveLength(2)

        // The first query answers late with the empty list it read before the creates.
        answerLate({connections: []})
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(createMock).toHaveBeenCalledTimes(2)
    })

    it("still connects the tools in a project switched to later", async () => {
        queryMock.mockResolvedValue({connections: []})
        createMock.mockImplementation(async ({connection: c}) => ({
            connection: connection(c.integration_key, c.slug),
        }))

        await ensureDefaultToolConnections("p1")
        await useProject("p2")
        expect(await ensureDefaultToolConnections("p2")).toHaveLength(2)

        expect(createMock).toHaveBeenCalledTimes(4)
    })

    it("creates nothing when the project changed while the query ran", async () => {
        let answer: (value: {connections: ToolConnection[]}) => void = () => undefined
        queryMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
        const result = ensureDefaultToolConnections("p1")
        await useProject("p2")
        answer({connections: []})

        expect(await result).toEqual([])
        expect(createMock).not.toHaveBeenCalled()
    })

    it("does not retry a failed connect on the next mint", async () => {
        queryMock.mockResolvedValue({connections: []})
        createMock.mockRejectedValue(new Error("no permission"))

        await ensureDefaultToolConnections("p1")
        await ensureDefaultToolConnections("p1")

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
