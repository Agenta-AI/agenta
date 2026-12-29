// @vitest-environment jsdom
/** A replayed MCP notice keeps its way out: the sign-in it resolves to, or the list of servers to fix. */
import {cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

/**
 * The project's settings rows. The card looks its server up by slug.
 *
 * Two of them, with the notice naming the second: a card that hands over whichever row it
 * finds first passes every single-row fixture ever written.
 */
const {CONNECTED_ROW, OTHER_ROW} = vi.hoisted(() => ({
    OTHER_ROW: {
        id: "endpoint-0",
        slug: "other-slug",
        name: "Another server",
        namespace: "custom",
        auth_mode: "oauth",
        data: {route: {base_url: "https://mcp.other.test"}},
    },
    CONNECTED_ROW: {
        id: "endpoint-1",
        slug: "mock-mcp-slug",
        name: "Mock MCP",
        namespace: "custom",
        auth_mode: "oauth",
        data: {route: {base_url: "https://mcp.mock.test"}},
    },
}))

/** Every reconnect this card has handed the sheet, newest last. */
const {opened} = vi.hoisted(() => ({opened: [] as ({slug?: string; name?: string} | null)[]}))

// The views stand in for themselves. A connect step opened without a reconnect starts at address
// entry, which repairs nothing and invites a second connection.
vi.mock("@agenta/entity-ui/mcpEndpoint", () => ({
    mcpConnectView: {id: "mcp.connect"},
    mcpFixView: {id: "mcp.fix"},
}))

vi.mock("@agenta/ui/view-stack", async () => {
    const {useEffect} = await import("react")
    interface Params {
        servers?: {name: string; slug: string | null; needsOwnSignIn: boolean}[]
        reconnect?: {slug?: string; name?: string} | null
    }
    return {
        RequestedView: ({
            request: {view, params},
        }: {
            request: {view: {id: string}; params: Params}
        }) => {
            const connects = view.id === "mcp.connect"
            useEffect(() => {
                if (connects) opened.push(params.reconnect ?? null)
            }, [connects, params.reconnect])
            if (connects) return <div data-testid="mcp-connect-journey" />
            return (
                <ul aria-label="servers to fix">
                    {params.servers?.map(({name, slug, needsOwnSignIn}) => (
                        <li key={name}>{needsOwnSignIn ? `own sign-in: ${slug}` : name}</li>
                    ))}
                </ul>
            )
        },
    }
})

vi.mock("@agenta/entities/mcpEndpoint", async (importOriginal) => {
    const {atom} = await import("jotai")
    const actual = await importOriginal<typeof import("@agenta/entities/mcpEndpoint")>()
    return {
        ...actual,
        mcpEndpointsQueryAtom: atom({data: [OTHER_ROW, CONNECTED_ROW]}),
        refreshMcpEndpointsAtom: atom(null, () => undefined),
    }
})

import {readMcpServerNotice} from "../../../src/model/mcpServerNotice"
import {TranscriptHostContext} from "../../../src/transcript/host"
import {McpNoticeCard} from "../../../src/transcript/McpNoticeCard"

/** The runner event as the durable transcript replays it, marker and all. */
const REPLAYED_NOTICE = {
    serverName: "mock-mcp",
    reasonCode: "handshake_http_error",
    status: 409,
    message: "MCP server mock-mcp failed to connect: 409",
    detail: {
        code: "auth_required",
        message: "Authorization required for custom/mock-mcp-slug ⟦agenta_code:auth_required⟧",
        retryable: false,
        details: {
            cause: "auth_required",
            requirement: {
                target: "custom/mock-mcp-slug",
                state: "needs_auth",
                connect: {endpoint: "/gateways/mcps/endpoints/endpoint-1/connect", body: {}},
            },
        },
    },
}

/** A server that failed for a reason nothing has classified as an authorization problem. */
const OTHER_FAILURE = {
    serverName: "mock-mcp",
    reasonCode: "handshake_unreachable",
    message: "MCP server mock-mcp failed to connect: handshake_unreachable",
    detail: null,
}

/** Each person uses their own sign-in, and the person of the run has none. */
const OWN_SIGN_IN_MISSING = {
    serverName: "mock-mcp",
    reasonCode: "handshake_http_error",
    status: 404,
    message: "MCP server mock-mcp failed to connect: 404",
    detail: {
        code: "sign_in_missing",
        message: "Sign in to Mock MCP to use it. ⟦agenta_code:sign_in_missing⟧",
        retryable: false,
        details: {cause: "sign_in_missing", target: "custom/mock-mcp-slug"},
    },
}

const UNSEEN = {
    ...REPLAYED_NOTICE,
    detail: {
        ...REPLAYED_NOTICE.detail,
        details: {
            ...REPLAYED_NOTICE.detail.details,
            requirement: {
                ...REPLAYED_NOTICE.detail.details.requirement,
                target: "custom/some-other-slug",
            },
        },
    },
}

const HOST = {
    sessionId: "s1",
    readsTurns: false,
    parts: {
        Answer: () => null,
        UserText: () => null,
        RunFailure: () => null,
        AgentChanges: () => null,
    },
}

const show = (records: unknown[], fixesMcpServers = true) =>
    render(
        <TranscriptHostContext.Provider value={{...HOST, fixesMcpServers}}>
            <McpNoticeCard
                notices={records.flatMap((record) => readMcpServerNotice(record) ?? [])}
            />
        </TranscriptHostContext.Provider>,
    )
const reconnect = () => screen.queryByRole("button", {name: "Reconnect"})

afterEach(() => {
    cleanup()
    opened.length = 0
})

describe("act-mcp-states: the MCP notice card", () => {
    it("signs in again to the connection its slug names, under that connection's name", () => {
        show([REPLAYED_NOTICE])
        expect(screen.getByRole("status").textContent).toContain("Mock MCP")
        expect(document.body.textContent).not.toContain("agenta_code")
        fireEvent.click(reconnect()!)
        expect(opened.at(-1)).toMatchObject({slug: "mock-mcp-slug", name: "Mock MCP"})
    })

    it.each([
        ["a failure that is not a sign-in", [OTHER_FAILURE]],
        ["a connection this project cannot see", [UNSEEN]],
        ["several servers", [REPLAYED_NOTICE, {...OTHER_FAILURE, serverName: "docs"}]],
    ])("%s opens the list of exactly those servers", (_, records) => {
        show(records)
        fireEvent.click(reconnect()!)
        const listed = within(screen.getByRole("list", {name: "servers to fix"}))
        expect(listed.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
            records.map((record) => record.serverName),
        )
        expect(opened).toEqual([])
    })

    it("asks the person for their own sign-in and opens it, not the project's", () => {
        show([OWN_SIGN_IN_MISSING])
        expect(screen.getByRole("status").textContent).toContain("Sign in to Mock MCP to use it")
        expect(reconnect()).toBeNull()
        fireEvent.click(screen.getByRole("button", {name: "Sign in"}))
        expect(screen.getByRole("listitem").textContent).toBe("own sign-in: mock-mcp-slug")
        expect(opened).toEqual([])
    })

    it("offers no fix to a reader who cannot make one", () => {
        show([REPLAYED_NOTICE], false)
        expect(screen.getByRole("status")).toBeTruthy()
        expect(reconnect()).toBeNull()
    })
})
