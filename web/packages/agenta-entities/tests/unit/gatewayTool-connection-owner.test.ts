/**
 * A connection made from a chat dock goes to the owner the person picked: "Only you" makes a
 * personal connection, "Project" a project one. Before, every connection went to the project.
 */
import {beforeEach, describe, expect, it, vi} from "vitest"

const {createToolConnection, queryToolConnections} = vi.hoisted(() => ({
    createToolConnection: vi.fn(async () => ({connection: {id: "c1"}})),
    queryToolConnections: vi.fn(async () => ({count: 0, connections: []})),
}))

vi.mock("../../src/gatewayTool/api", () => ({
    createToolConnection,
    queryToolConnections,
    deleteToolConnection: vi.fn(),
    refreshToolConnection: vi.fn(),
}))
// The hook only memoizes callbacks, so it runs as a plain function here.
vi.mock("react", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react")>()),
    useCallback: <T>(callback: T) => callback,
}))
vi.mock("@agenta/shared/api", () => ({
    getHostQueryClient: () => ({invalidateQueries: vi.fn()}),
}))

const {useToolsConnections} = await import("../../src/gatewayTool/hooks/useToolsConnections")

beforeEach(() => {
    createToolConnection.mockClear()
    queryToolConnections.mockClear()
})

describe("useToolsConnections owner", () => {
    it("creates the connection under the chosen owner", async () => {
        await useToolsConnections("github").handleCreate({slug: "github", mode: "oauth"}, "user")
        expect(createToolConnection).toHaveBeenCalledWith(
            expect.objectContaining({
                connection: expect.objectContaining({slug: "github", integration_key: "github"}),
            }),
            "user",
        )
    })

    it("looks for an earlier row among the same owner's connections", async () => {
        await useToolsConnections("github").findBySlug("github", "user")
        expect(queryToolConnections).toHaveBeenCalledWith({
            provider_key: "composio",
            integration_key: "github",
            ownerKind: "user",
        })
    })
})
