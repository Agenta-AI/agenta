/**
 * The app sign-in flow: the connect-mode resolver (telegram has no managed OAuth), the guard that
 * keeps a click from firing the agent's raw hint, the error detail, and the flow's end states.
 */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {handleCreate, handleRefresh, findBySlug} = vi.hoisted(() => ({
    handleCreate: vi.fn(async () => ({connection: {}})),
    handleRefresh: vi.fn(async () => ({connection: {}})),
    findBySlug: vi.fn(async (): Promise<unknown> => null),
}))

vi.mock("@agenta/entities/gatewayTool", () => ({
    useToolIntegrationDetail: () => ({integration: {auth_schemes: ["oauth"]}, isLoading: false}),
    useToolsConnections: () => ({
        handleCreate,
        handleRefresh,
        findBySlug,
        invalidate: vi.fn(),
    }),
    useToolIntegrationConnections: () => ({connections: [], isLoading: false}),
    isConnectionValid: (connection: {flags?: {is_valid?: boolean}} | null) =>
        connection?.flags?.is_valid === true,
}))

import {
    connectErrorDetail,
    isConnectModeResolving,
    resolveConnectMode,
    useConnectFlow,
} from "../../src/clientTools/useConnectFlow"

describe("resolveConnectMode", () => {
    it("RENDER fallback: keeps the hint when the catalog has no auth_schemes yet (loading, or backend reported none) — `isConnectModeResolving` below is what stops a click from acting on this before it's verified", () => {
        expect(resolveConnectMode("oauth", undefined)).toBe("oauth")
        expect(resolveConnectMode("oauth", null)).toBe("oauth")
        expect(resolveConnectMode("api_key", [])).toBe("api_key")
    })

    it("keeps the hint when the toolkit actually supports it", () => {
        expect(resolveConnectMode("oauth", ["oauth"])).toBe("oauth")
        expect(resolveConnectMode("api_key", ["api_key"])).toBe("api_key")
        expect(resolveConnectMode("oauth", ["oauth", "api_key"])).toBe("oauth")
    })

    it("telegram case: an 'oauth' hint against a toolkit with only api_key falls back to api_key", () => {
        expect(resolveConnectMode("oauth", ["api_key"])).toBe("api_key")
    })

    it("the reverse: an 'api_key' hint against an oauth-only toolkit falls back to oauth", () => {
        expect(resolveConnectMode("api_key", ["oauth"])).toBe("oauth")
    })
})

describe("isConnectModeResolving", () => {
    it("blocks: a real integration key, the catalog lookup in flight, not timed out — the exact window a click must not act in", () => {
        expect(
            isConnectModeResolving({
                hasIntegrationKey: true,
                queryIsLoading: true,
                timedOut: false,
            }),
        ).toBe(true)
    })

    it("unblocks once the lookup settles (success or error) — queryIsLoading flips false", () => {
        expect(
            isConnectModeResolving({
                hasIntegrationKey: true,
                queryIsLoading: false,
                timedOut: false,
            }),
        ).toBe(false)
    })

    it("unblocks for a malformed call with no integration key, even mid-'loading' — a disabled TanStack Query reports isLoading:true forever, which must not permanently disable Connect", () => {
        expect(
            isConnectModeResolving({
                hasIntegrationKey: false,
                queryIsLoading: true,
                timedOut: false,
            }),
        ).toBe(false)
    })

    it("unblocks once timed out, even if the query is still loading — a stuck lookup (dead network) cannot latch the button disabled forever", () => {
        expect(
            isConnectModeResolving({hasIntegrationKey: true, queryIsLoading: true, timedOut: true}),
        ).toBe(false)
    })
})

describe("connectErrorDetail", () => {
    it("is the backend's detail string on a 4xx", () => {
        const err = {statusCode: 422, body: {detail: "telegram requires custom OAuth credentials."}}
        expect(connectErrorDetail(err)).toBe("telegram requires custom OAuth credentials.")
    })

    it("is null on a 5xx even with a detail present", () => {
        expect(
            connectErrorDetail({statusCode: 502, body: {detail: "upstream exploded"}}),
        ).toBeNull()
    })

    it("is null when there is no parseable body or detail", () => {
        expect(connectErrorDetail(new Error("network down"))).toBeNull()
        expect(connectErrorDetail({statusCode: 422, body: {}})).toBeNull()
        expect(connectErrorDetail(null)).toBeNull()
    })
})

/** A popup handle the flow can navigate, poll and close. */
const fakePopup = () => ({closed: false, location: {href: ""}, close: vi.fn()})

/** Mount the hook for one parked call and hand back its API. */
const mountFlow = async (owner?: "user" | "project") => {
    const meta = {
        toolCallId: "connect-1",
        input: {integration: "github"},
        settled: false,
    } as Parameters<typeof useConnectFlow>[0]
    const host = document.createElement("div")
    const root = createRoot(host)
    let flow!: ReturnType<typeof useConnectFlow>
    const Probe = () => {
        flow = useConnectFlow(meta, owner)
        return null
    }
    await act(async () => {
        root.render(createElement(Probe))
    })
    return {
        get flow() {
            return flow
        },
        unmount: () => act(async () => root.unmount()),
    }
}

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    handleCreate.mockClear()
    handleRefresh.mockClear()
    findBySlug.mockReset()
    findBySlug.mockResolvedValue(null)
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe("retry reuses the row the first attempt created", () => {
    const pending = {id: "conn-1", slug: "github", flags: {is_valid: false, is_active: true}}

    it("refreshes a pending row under the slug instead of creating it again (409)", async () => {
        findBySlug.mockResolvedValue(pending)
        handleRefresh.mockResolvedValueOnce({
            connection: {...pending, data: {redirect_url: "https://composio.test/link"}},
        })
        const popup = fakePopup()
        vi.stubGlobal(
            "open",
            vi.fn(() => popup),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        expect(handleCreate).not.toHaveBeenCalled()
        expect(handleRefresh).toHaveBeenCalledWith("conn-1")
        expect(popup.location.href).toBe("https://composio.test/link")
        expect(mounted.flow.phase).toBe("connecting")
        await act(async () => mounted.flow.cancel())
        expect(mounted.flow.phase).toBe("idle")
        expect(mounted.flow.problem).toBeNull()
        await mounted.unmount()
    })

    it("a row already authorized elsewhere is connected without a window", async () => {
        findBySlug.mockResolvedValue({...pending, flags: {is_valid: true, is_active: true}})
        const popup = fakePopup()
        vi.stubGlobal(
            "open",
            vi.fn(() => popup),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        expect(handleCreate).not.toHaveBeenCalled()
        expect(popup.close).toHaveBeenCalled()
        expect(mounted.flow.phase).toBe("connected")
        await mounted.unmount()
    })

    it("no row yet: creates one under the chosen owner", async () => {
        handleCreate.mockResolvedValueOnce({
            connection: {id: "conn-2", data: {redirect_url: "https://composio.test/new"}},
        })
        vi.stubGlobal(
            "open",
            vi.fn(() => fakePopup()),
        )
        const mounted = await mountFlow("user")
        await act(async () => {
            await mounted.flow.runConnect()
        })
        expect(findBySlug).toHaveBeenCalledWith("github", "user")
        expect(handleCreate).toHaveBeenCalledWith(
            {slug: "github", name: "github", mode: "oauth"},
            "user",
        )
        await act(async () => mounted.flow.cancel())
        await mounted.unmount()
    })
})

describe("the window", () => {
    it("opens synchronously in the click, before any request resolves (iOS)", async () => {
        let resolveLookup!: (value: null) => void
        findBySlug.mockImplementationOnce(() => new Promise((resolve) => (resolveLookup = resolve)))
        handleCreate.mockResolvedValueOnce({
            connection: {data: {redirect_url: "https://composio.test/link"}},
        })
        const popup = fakePopup()
        const open = vi.fn(() => popup)
        vi.stubGlobal("open", open)
        const mounted = await mountFlow()
        let run!: Promise<void>
        act(() => {
            run = mounted.flow.runConnect()
        })
        expect(open).toHaveBeenCalledTimes(1)
        expect(open.mock.calls[0][0]).toBe("")
        await act(async () => {
            resolveLookup(null)
            await run
        })
        expect(popup.location.href).toBe("https://composio.test/link")
        await act(async () => mounted.flow.cancel())
        await mounted.unmount()
    })

    it("a blocked window ends in the blocked problem and leaves Connect ready", async () => {
        handleCreate.mockResolvedValueOnce({
            connection: {data: {redirect_url: "https://composio.test/link"}},
        })
        vi.stubGlobal(
            "open",
            vi.fn(() => null),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        expect(mounted.flow.phase).toBe("idle")
        expect(mounted.flow.problem).toEqual({kind: "blocked"})
        await mounted.unmount()
    })

    it("closes the window when the create call fails and keeps the server's reason", async () => {
        handleCreate.mockRejectedValueOnce({statusCode: 422, body: {detail: "nope"}})
        const popup = fakePopup()
        vi.stubGlobal(
            "open",
            vi.fn(() => popup),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        expect(popup.close).toHaveBeenCalled()
        expect(mounted.flow.problem).toEqual({kind: "failed", detail: "nope"})
        await mounted.unmount()
    })

    it("a window closed before success ends in the cancelled problem", async () => {
        vi.useFakeTimers()
        handleCreate.mockResolvedValueOnce({
            connection: {data: {redirect_url: "https://composio.test/link"}},
        })
        const popup = fakePopup()
        vi.stubGlobal(
            "open",
            vi.fn(() => popup),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        popup.closed = true
        await act(async () => {
            vi.advanceTimersByTime(1000)
        })
        expect(mounted.flow.problem).toEqual({kind: "cancelled"})
        await mounted.unmount()
    })

    it("stops after three minutes with the timeout problem", async () => {
        vi.useFakeTimers()
        handleCreate.mockResolvedValueOnce({
            connection: {data: {redirect_url: "https://composio.test/link"}},
        })
        vi.stubGlobal(
            "open",
            vi.fn(() => fakePopup()),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        await act(async () => {
            vi.advanceTimersByTime(180_000)
        })
        expect(mounted.flow.phase).toBe("idle")
        expect(mounted.flow.problem).toEqual({kind: "timeout"})
        await mounted.unmount()
    })

    it("is connected at once when there is no sign-in step", async () => {
        handleCreate.mockResolvedValueOnce({connection: {id: "conn-3", data: {}}})
        const popup = fakePopup()
        vi.stubGlobal(
            "open",
            vi.fn(() => popup),
        )
        const mounted = await mountFlow()
        await act(async () => {
            await mounted.flow.runConnect()
        })
        expect(popup.close).toHaveBeenCalled()
        expect(mounted.flow.phase).toBe("connected")
        await mounted.unmount()
    })
})
