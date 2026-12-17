// @vitest-environment jsdom
/** A replayed MCP notice keeps its way out: the sign-in it resolves to, or the host's list. */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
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

// The sheet stands in for itself and records what it is given. A journey opened without a
// reconnect starts at address entry, which repairs nothing and invites a second connection.
vi.mock("@agenta/entity-ui/mcpEndpoint", () => ({
    McpConnectJourney: ({
        open,
        reconnect,
    }: {
        open: boolean
        reconnect?: {slug?: string; name?: string} | null
    }) => {
        if (open) opened.push(reconnect ?? null)
        return open ? <div data-testid="mcp-connect-journey" /> : null
    },
}))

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

const show = (records: unknown[], onFixMcpServers?: () => void) =>
    render(
        <TranscriptHostContext.Provider value={{...HOST, onFixMcpServers}}>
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
    ])("%s opens the server list, and shows no dead button without one", (_, records) => {
        const onFix = vi.fn()
        const {unmount} = show(records, onFix)
        fireEvent.click(reconnect()!)
        expect(onFix).toHaveBeenCalledOnce()
        expect(opened).toEqual([])
        unmount()
        show(records)
        expect(screen.getByRole("status")).toBeTruthy()
        expect(reconnect()).toBeNull()
    })
})
