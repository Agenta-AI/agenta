/** The connect view asks "Who can use it" with the address, and signs in for that owner. */
import {act, createElement, useState} from "react"

import {
    detectedAuthMode,
    type McpJourneyState,
    type McpJourneyStatus,
} from "@agenta/entities/mcpEndpoint"
import {ViewStackHost, useViewStack} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

import {
    mcpConnectView,
    type McpConnectViewParams,
} from "../../src/DrillInView/SchemaControls/agentTemplate/views/mcpConnectView"

import {byText, click, findByText, isOff, waitFor} from "./domHelpers"

const {useMcpConnectJourney, secrets} = vi.hoisted(() => ({
    useMcpConnectJourney: vi.fn(),
    secrets: [] as {id: string; slug: string}[],
}))

vi.mock("@agenta/entities/mcpEndpoint", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/mcpEndpoint")>()),
    useMcpConnectJourney,
}))

vi.mock("@agenta/entities/project", () => ({
    fetchProject: async () => ({project_name: "Support"}),
}))

vi.mock("@agenta/shared/api", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/shared/api")>()),
    getAgentaApiUrl: () => "https://api.example.test",
}))

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    // An empty list for the lists, and a present value for the project id.
    useAtomValue: () => secrets,
    useSetAtom: () => async () => undefined,
}))

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

const OAUTH_PROBE = {
    reachable: true,
    server_name: "linear",
    auth: {mode: "oauth" as const, scopes_offered: []},
}

const journeyState = (status: McpJourneyStatus): McpJourneyState => ({
    url: "https://mcp.linear.app/mcp",
    name: "linear",
    nameTouched: false,
    probe: OAUTH_PROBE,
    savedUrlProbe: null,
    authMode: detectedAuthMode(OAUTH_PROBE),
    authModeTouched: false,
    oauthOffered: true,
    scopesOffered: [],
    scopesSelected: [],
    oauthClientId: "",
    oauthClientSecretId: null,
    oauthClientAuthMethod: null,
    savedOauthConfig: null,
    scopesSaved: null,
    endpointId: null,
    slug: null,
    createdHere: true,
    failureStatus: null,
    error: null,
    status,
})

const finish = vi.fn()
/** Moves the journey that the view shows to another status. */
let move: (state: McpJourneyState) => void
const stubJourney = (initial: McpJourneyState, steps: Record<string, unknown> = {}) =>
    useMcpConnectJourney.mockImplementation(() => {
        const [state, setState] = useState(initial)
        move = setState
        return {
            state,
            popupName: "mcp_consent",
            expectsConsent: true,
            setUrl: vi.fn(),
            editUrl: vi.fn(),
            submitUrl: vi.fn(),
            setName: vi.fn(),
            selectAuthMode: vi.fn(),
            submitName: vi.fn(),
            toggleScope: vi.fn(),
            setOauthClient: vi.fn(),
            reloadSavedOauthConfig: vi.fn(),
            submitScopes: vi.fn(),
            startScopeDiscovery: vi.fn(),
            submitManualCredential: vi.fn(),
            skipAuthentication: vi.fn(),
            finish,
            cancel: vi.fn(),
            cancelConsent: vi.fn(),
            retry: vi.fn(),
            abandonAttempt: vi.fn(),
            ...steps,
        }
    })

const Opener = ({params}: {params: McpConnectViewParams}) => {
    const stack = useViewStack()
    return (
        <button onClick={() => void stack.open(mcpConnectView, params, {kind: "project"})}>
            open
        </button>
    )
}

let root: Root
let host: HTMLDivElement

const openWith = async (params: McpConnectViewParams) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <ViewStackHost rootTitle="Agent">{createElement(Opener, {params})}</ViewStackHost>
            </QueryClientProvider>,
        ),
    )
    await click(byText("open"))
}

/** The owner the journey was last asked to sign in for. */
const radio = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((node) =>
        node.textContent?.startsWith(label),
    )
const lastOwner = () => useMcpConnectJourney.mock.calls.at(-1)?.[0]?.owner

beforeAll(async () => {
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/McpConnectViewBody")
}, 300_000)

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    useMcpConnectJourney.mockReset()
})

describe("Connect server, who can use it", () => {
    it("asks who can use it, starts on Only me, and says what it means", async () => {
        stubJourney(journeyState("url_entry"))
        await openWith({owners: ["user", "project"]})
        await findByText("Who can use it")
        expect(radio("Only me")?.getAttribute("aria-checked")).toBe("true")
        expect(radio("Project")).toBeTruthy()
        expect(lastOwner()).toBe("user")
    })

    it("hands Project to the journey as the project's sign-in", async () => {
        stubJourney(journeyState("url_entry"))
        await openWith({owners: ["user", "project"]})
        await findByText("Who can use it")
        await click(radio("Project"))
        expect(lastOwner()).toBe("project")
    })

    it("does not ask where the opener allows one owner", async () => {
        stubJourney(journeyState("url_entry"))
        await openWith({})
        await findByText("Connect", "button")
        expect(radio("Only me")).toBeUndefined()
        expect(lastOwner()).toBe("project")
    })

    it("uses the one permitted owner without asking", async () => {
        stubJourney(journeyState("url_entry"))
        await openWith({owners: ["user"]})
        await findByText("Connect", "button")
        expect(radio("Only me")).toBeUndefined()
        expect(lastOwner()).toBe("user")
    })

    it("does not ask on a reconnect, which repairs the project's sign-in", async () => {
        stubJourney(journeyState("naming"))
        await openWith({
            owners: ["user", "project"],
            reconnect: {
                id: "id-linear",
                slug: "linear",
                name: "linear",
                url: "https://mcp.linear.app/mcp",
                authMode: "oauth",
            } as McpConnectViewParams["reconnect"],
        })
        await findByText("", '[data-testid="mcp-connect-journey"]')
        expect(radio("Only me")).toBeUndefined()
        expect(lastOwner()).toBe("project")
    })
})

describe("a credential that is stored and not yet a connection", () => {
    const back = () => document.querySelector<HTMLElement>('button[aria-label="Back to Agent"]')

    it("stays busy from the press to the answer about the key", async () => {
        secrets.push({id: "sec-1", slug: "linear_key"})
        const keyState = (status: McpJourneyStatus) => ({
            ...journeyState(status),
            authMode: "api_key" as const,
        })
        // As the real journey: the row is made first, then its key is sent and checked.
        stubJourney(keyState("verify_failed"), {
            submitName: async () => {
                move(keyState("creating"))
                await new Promise((resolve) => setTimeout(resolve, 20))
                move(keyState("manual_auth"))
            },
            submitManualCredential: async () => move(keyState("verifying")),
        })
        await openWith({
            reconnect: {
                id: "id-linear",
                slug: "linear",
                name: "linear",
                url: "https://mcp.linear.app/mcp",
                authMode: "api_key",
                secretId: "sec-1",
            } as McpConnectViewParams["reconnect"],
        })
        await findByText("", '[data-testid="mcp-connect-journey"]')
        await click(byText("Try again"))
        await findByText("Setting up the connection…")
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
        expect(isOff(byText("Cancel")?.closest("button"))).toBe(true)
        expect(document.querySelector('button[aria-busy="true"]')).toBeTruthy()
        await act(async () => move(keyState("verify_failed")))
        await waitFor(() => expect(isOff(byText("Cancel")?.closest("button"))).toBe(false))
        secrets.length = 0
    })

    it("holds Cancel while a key is checked, and gives it back when the server refuses", async () => {
        stubJourney(journeyState("naming"))
        await openWith({})
        await findByText("", '[data-testid="mcp-connect-journey"]')
        await act(async () => move({...journeyState("verifying"), authMode: "api_key"}))
        await waitFor(() => expect(isOff(byText("Cancel"))).toBe(true))
        await act(async () => move({...journeyState("verify_failed"), authMode: "api_key"}))
        await waitFor(() => expect(isOff(byText("Cancel"))).toBe(false))
    })

    it("lets nobody leave, then hands the connection over and leaves", async () => {
        stubJourney(journeyState("naming"))
        const onConnected = vi.fn()
        const onLeft = vi.fn()
        await openWith({onConnected, onLeft})
        await findByText("", '[data-testid="mcp-connect-journey"]')
        await act(async () => move(journeyState("saving")))
        await findByText("", '[data-testid="mcp-connect-waiting"]')
        expect(finish).toHaveBeenCalled()
        await click(back())
        expect(document.querySelector('[data-testid="mcp-connect-waiting"]')).toBeTruthy()

        const made = {id: "id-1", slug: "linear", name: "linear", owner: "project" as const}
        const connect = useMcpConnectJourney.mock.calls.at(-1)?.[0]?.onConnected
        await act(async () => {
            move(journeyState("connected"))
            connect(made)
        })
        await waitFor(() => expect(onConnected).toHaveBeenCalledWith(made))
        expect(document.querySelector('[data-testid="mcp-connect-journey"]')).toBeNull()
        expect(onLeft).not.toHaveBeenCalled()
    })
})
