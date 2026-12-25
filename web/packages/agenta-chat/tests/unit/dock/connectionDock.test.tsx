/**
 * The connection docks: an app sign-in (ConnectionDock) and a gateway target's provider key
 * (ProviderKeyDock), each rendered in a real DockStack.
 */
import {act, cleanup, fireEvent, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

interface OpenedParams {
    reconnect?: {slug?: string} | null
    request?: {onSaved: () => void}
}

const {handleCreate, findBySlug, endpoints, journeys, connected, provider} = vi.hoisted(() => ({
    connected: {rows: [] as unknown[]},
    handleCreate: vi.fn(),
    findBySlug: vi.fn(async (): Promise<unknown> => null),
    endpoints: [] as Record<string, unknown>[],
    provider: {save: null as (() => void) | null},
    journeys: [] as ({slug?: string} | null)[],
}))

vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    useToolIntegrationDetail: () => ({
        integration: {name: "GitHub", logo: null, auth_schemes: ["oauth"]},
        isLoading: false,
    }),
    useToolsConnections: () => ({
        handleCreate,
        handleRefresh: vi.fn(),
        findBySlug,
        invalidate: vi.fn(),
    }),
    useToolIntegrationConnections: () => ({connections: connected.rows, isLoading: false}),
}))
vi.mock("@agenta/entity-ui/secretProvider", () => ({
    providerIconFor: () => () => null,
    providerAddView: {id: "provider.add"},
}))
vi.mock("@agenta/entity-ui/mcpEndpoint", () => ({mcpConnectView: {id: "mcp.connect"}}))
vi.mock("@agenta/ui/view-stack", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/ui/view-stack")>()),
    useViewOpener: () => ({
        open: async (view: {id: string}, params: OpenedParams) => {
            if (view.id === "provider.add") provider.save = params.request?.onSaved ?? null
            else journeys.push(params.reconnect ?? null)
            return true
        },
        dialog: null,
    }),
}))
// The gateway flow reads the catalog drawer and endpoint atoms; neither matters here.
vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtom: () => [false, vi.fn()],
    useAtomValue: () => ({data: endpoints}),
}))

const {ConnectionDock, ProviderKeyDock} = await import("../../../src/dock/connection")
const {connectRequestOf} = await import("../../../src/clientTools/connectInteractions")
const {dockEntry, renderDocks} = await import("./renderDock")

type Meta = Parameters<typeof ConnectionDock>[0]["meta"]

const metaFor = (input: unknown): Meta =>
    ({
        toolCallId: "call-1",
        toolName: "request_connection",
        state: "input-available",
        input,
        output: undefined,
        settled: false,
        part: {},
    }) as unknown as Meta

const canAnswer = {kind: "can-answer"} as const

const renderApp = ({
    settle = vi.fn(async () => true),
    canConnect = true,
    personalAccounts = true,
}: {
    settle?: ReturnType<typeof vi.fn>
    canConnect?: boolean
    personalAccounts?: boolean
} = {}) => {
    renderDocks([
        dockEntry(
            "call-1",
            () => (
                <ConnectionDock
                    meta={metaFor({integration: "github"})}
                    settle={settle}
                    agentShared={false}
                    personalAccounts={personalAccounts}
                    canConnect={canConnect}
                    access={canAnswer}
                />
            ),
            {kind: "connection", name: "GitHub", status: "Needs a connection"},
        ),
    ])
    return settle
}

const button = (name: string) => screen.getByRole("button", {name})
const fakePopup = () => ({closed: false, location: {href: ""}, close: vi.fn()})

beforeEach(() => {
    endpoints.length = 0
    connected.rows = []
    journeys.length = 0
    handleCreate.mockReset()
    findBySlug.mockReset()
    findBySlug.mockResolvedValue(null)
    vi.stubGlobal(
        "open",
        vi.fn(() => fakePopup()),
    )
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe("an app connected in another place", () => {
    it.each([
        ["can-answer", 1],
        ["read-only", 0],
        ["checking", 0],
    ])("a viewer with access %s sends %d answers", async (kind, answers) => {
        vi.useFakeTimers()
        try {
            const settle = vi.fn(async () => true)
            const entries = () => [
                dockEntry("call-1", () => (
                    <ConnectionDock
                        meta={metaFor({integration: "github", slug: "github"})}
                        settle={settle}
                        agentShared={false}
                        personalAccounts
                        canConnect
                        access={{kind, line: "Waiting for Maya."} as never}
                    />
                )),
            ]
            const {rerenderDocks} = renderDocks(entries())
            connected.rows = [
                {slug: "github", flags: {is_active: true, is_valid: true}, status: "ACTIVE"},
            ]
            rerenderDocks(entries())
            await act(async () => vi.advanceTimersByTime(2500))
            expect(settle).toHaveBeenCalledTimes(answers)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("ProviderKeyDock", () => {
    it("asks a gateway target for a provider key, never for an app sign-in (UN-02)", async () => {
        const meta = metaFor({target: {plane: "llm", name: "openai"}})
        expect(connectRequestOf(meta).kind).toBe("provider-key")
        const settle = vi.fn(async () => true)
        renderDocks([
            dockEntry(
                "call-1",
                () => <ProviderKeyDock meta={meta} settle={settle} canAddKeys access={canAnswer} />,
                {kind: "connection", name: "OpenAI"},
            ),
        ])

        expect(screen.queryByRole("radiogroup")).toBeNull()
        fireEvent.click(button("Add OpenAI key"))
        await waitFor(() => expect(provider.save).not.toBeNull())
        act(() => provider.save?.())

        await waitFor(() =>
            expect(settle).toHaveBeenCalledWith({
                toolName: "request_connection",
                toolCallId: "call-1",
                output: {connected: true, target: {plane: "llm", name: "openai"}},
            }),
        )
        expect(handleCreate).not.toHaveBeenCalled()
        expect(findBySlug).not.toHaveBeenCalled()
    })

    it("opens the reconnect sheet on the MCP server the agent named, not the first one (D154)", () => {
        endpoints.push(
            {
                id: "mcp-1",
                slug: "linear",
                name: "Linear",
                namespace: "custom",
                auth_mode: "oauth",
                data: {route: {base_url: "https://mcp.linear.app/mcp"}},
            },
            {
                id: "mcp-9",
                slug: "octolens",
                name: "Octolens",
                namespace: "custom",
                auth_mode: "oauth",
                data: {route: {base_url: "https://app.octolens.com/mcp"}},
            },
        )
        const meta = metaFor({target: {plane: "mcp", name: "octolens"}})
        renderDocks([
            dockEntry(
                "call-1",
                () => (
                    <ProviderKeyDock meta={meta} settle={vi.fn()} canAddKeys access={canAnswer} />
                ),
                {kind: "connection", name: "Octolens"},
            ),
        ])

        fireEvent.click(screen.getByRole("button", {name: /^Connect/}))

        expect(journeys.at(-1)).toMatchObject({slug: "octolens"})
    })

    it("without edit_secret shows the lock line and Skip only", () => {
        renderDocks([
            dockEntry(
                "call-1",
                () => (
                    <ProviderKeyDock
                        meta={metaFor({target: {plane: "llm", name: "openai"}})}
                        settle={vi.fn()}
                        canAddKeys={false}
                        access={canAnswer}
                    />
                ),
                {kind: "connection"},
            ),
        ])
        expect(screen.getByText("Only project editors can add an API key for OpenAI.")).toBeTruthy()
        expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Skip"])
    })
})

describe("ConnectionDock", () => {
    it("creates the connection under the chosen scope", async () => {
        handleCreate.mockResolvedValue({connection: {data: {redirect_url: "https://x.test"}}})
        renderApp()

        // A private agent defaults to Only you.
        fireEvent.click(button("Connect"))
        await waitFor(() => expect(handleCreate).toHaveBeenCalledTimes(1))
        expect(handleCreate).toHaveBeenLastCalledWith(
            {slug: "github", name: "github", mode: "oauth"},
            "user",
        )
        expect(findBySlug).toHaveBeenLastCalledWith("github", "user")

        fireEvent.click(button("Cancel"))
        fireEvent.click(screen.getByRole("radio", {name: /Project/}))
        fireEvent.click(button("Connect"))
        await waitFor(() => expect(handleCreate).toHaveBeenCalledTimes(2))
        expect(handleCreate).toHaveBeenLastCalledWith(
            {slug: "github", name: "github", mode: "oauth"},
            "project",
        )
    })

    it("uses the project scope, without a segment, when personal accounts are off", async () => {
        handleCreate.mockResolvedValue({connection: {data: {redirect_url: "https://x.test"}}})
        renderApp({personalAccounts: false})
        expect(screen.queryByRole("radiogroup")).toBeNull()
        expect(screen.getByText("for this project")).toBeTruthy()
        fireEvent.click(button("Connect"))
        await waitFor(() =>
            expect(handleCreate).toHaveBeenLastCalledWith(expect.anything(), "project"),
        )
    })

    it("keeps the dock with an error banner when the connect call fails", async () => {
        handleCreate.mockRejectedValue({statusCode: 422, body: {detail: "No OAuth app"}})
        const settle = renderApp()

        fireEvent.click(button("Connect"))

        expect(await screen.findByText("GitHub did not connect: No OAuth app")).toBeTruthy()
        expect(button("Try again")).toBeTruthy()
        expect(button("Skip")).toBeTruthy()
        expect(settle).not.toHaveBeenCalled()
    })

    it("answers connected when the sign-in lands", async () => {
        handleCreate.mockResolvedValue({connection: {id: "c1", data: {}}})
        const settle = renderApp()
        await act(async () => {
            fireEvent.click(button("Connect"))
        })
        await waitFor(() =>
            expect(settle).toHaveBeenCalledWith({
                toolName: "request_connection",
                toolCallId: "call-1",
                output: {connected: true, integration: "github", slug: "github"},
            }),
        )
    })

    it("without edit_tools shows the lock line and Skip only", () => {
        const settle = renderApp({canConnect: false})
        expect(screen.getByText("Only project editors can connect GitHub.")).toBeTruthy()
        expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Skip"])
        fireEvent.click(button("Skip"))
        expect(settle).toHaveBeenCalledWith(
            expect.objectContaining({output: expect.objectContaining({reason: "declined"})}),
        )
    })
})
