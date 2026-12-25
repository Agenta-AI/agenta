/** The connect step, one journey state at a time: what each state lets the person do and says. */
import {act, createElement} from "react"

import {
    detectedAuthMode,
    type McpJourneyState,
    type McpJourneyStatus,
} from "@agenta/entities/mcpEndpoint"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {useMcpConnectJourney} = vi.hoisted(() => ({useMcpConnectJourney: vi.fn()}))

vi.mock("@agenta/entities/mcpEndpoint", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/mcpEndpoint")>()),
    useMcpConnectJourney,
}))

vi.mock("@agenta/shared/api", () => ({getAgentaApiUrl: () => "https://api.example.test"}))

const {SECRETS, vault} = vi.hoisted(() => {
    const SECRETS = [{id: "sec-1", slug: "axiom_token", name: "axiom_token"}]
    return {SECRETS, vault: {current: SECRETS as unknown}}
})

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtomValue: () => vault.current,
    useSetAtom: () => async () => undefined,
}))

import {ConnectHarness, type ConnectHarnessProps} from "./mcpConnectHarness"

/** jsdom has none, and the Radix select trigger measures itself on mount. */
class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const OAUTH_PROBE = {
    reachable: true,
    server_name: "Linear",
    auth: {mode: "oauth" as const, scopes_offered: ["read", "write"]},
}

const KEY_PROBE = {
    reachable: true,
    server_name: "Axiom",
    auth: {mode: "unknown" as const, scopes_offered: []},
}

const state = (over: Partial<McpJourneyState> & {status: McpJourneyStatus}): McpJourneyState => ({
    url: "",
    name: "",
    nameTouched: false,
    probe: null,
    savedUrlProbe: null,
    // The probe sets the first value, as in the journey.
    authMode: over.probe ? detectedAuthMode(over.probe) : "none",
    authModeTouched: false,
    oauthOffered: over.probe?.auth.mode === "oauth",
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
    ...over,
})

/** The stub the last `open` handed the sheet, for the cases that assert what it was asked. */
let asked: Record<string, ReturnType<typeof vi.fn>>

const open = async (current: McpJourneyState, props: Partial<ConnectHarnessProps> = {}) => {
    asked = {
        setUrl: vi.fn(),
        cancelConsent: vi.fn(),
        onClose: vi.fn(),
        selectAuthMode: vi.fn(),
        setOauthClient: vi.fn(),
        toggleScope: vi.fn(),
        submitName: vi.fn(),
    }
    useMcpConnectJourney.mockReturnValue({
        state: current,
        popupName: "mcp_consent",
        expectsConsent: current.probe?.auth.mode === "oauth",
        setUrl: asked.setUrl,
        submitUrl: vi.fn(),
        setName: vi.fn(),
        selectAuthMode: asked.selectAuthMode,
        submitName: asked.submitName,
        editUrl: vi.fn(),
        reloadSavedOauthConfig: vi.fn(),
        toggleScope: asked.toggleScope,
        setOauthClient: asked.setOauthClient,
        submitScopes: vi.fn(),
        startScopeDiscovery: vi.fn(),
        submitManualCredential: vi.fn(),
        skipAuthentication: vi.fn(),
        finish: vi.fn(() => new Promise(() => undefined)),
        cancel: vi.fn(),
        cancelConsent: asked.cancelConsent,
        retry: vi.fn(),
        abandonAttempt: vi.fn(),
    })
    await act(async () => {
        root.render(createElement(ConnectHarness, {onClose: vi.fn(), ...props}))
    })
    for (let i = 0; i < 4; i++) {
        await act(async () => {
            await Promise.resolve()
        })
    }
}

/** Everything the step says, with the whitespace JSX leaves behind normalized away. */
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ").trim()

/** The control a visible label points at. */
const control = (label: string): HTMLElement | null => {
    const node = [...document.querySelectorAll("label")].find((candidate) =>
        candidate.textContent?.trim().startsWith(label),
    )
    const id = node?.getAttribute("for")
    return id ? document.getElementById(id) : null
}

/** The text of whatever a control points `aria-describedby` at. */
const describedText = (element: HTMLElement | null): string =>
    (element?.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")

const button = (label: string) =>
    [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === label)

const press = async (element: Element | undefined) => {
    await act(async () => {
        element?.dispatchEvent(new MouseEvent("click", {bubbles: true}))
    })
}

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    useMcpConnectJourney.mockReset()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vault.current = SECRETS
    vi.unstubAllGlobals()
})

const oauth = (over: Partial<McpJourneyState> = {}) =>
    state({
        status: "naming",
        url: "https://mcp.linear.app/mcp",
        name: "Linear",
        probe: OAUTH_PROBE,
        ...over,
    })

const failed = (cause: string, response?: {status: number; body: string}) =>
    state({
        status: "check_failed",
        url: "https://mcp.internal.acme.dev/sse",
        error: "What the check said.",
        probe: {
            reachable: false,
            auth: {mode: "unknown", scopes_offered: []},
            problem: {cause, message: "What the check said.", response},
        },
    })

describe("an address the check refused", () => {
    it("keeps the address, and points the field at a reason that fits the cause", async () => {
        const reasons: string[] = []
        for (const cause of ["unreachable", "not_an_mcp_server", "unsupported_transport"]) {
            await open(failed(cause))
            const field = control("Server URL") as HTMLInputElement
            expect(field.value).toBe("https://mcp.internal.acme.dev/sse")
            reasons.push(describedText(field))
        }
        expect(reasons.every(Boolean)).toBe(true)
        expect(new Set(reasons).size).toBe(3)
        expect(button("Try again")).toBeDefined()
    })

    it("shows the answer of a server it could not reach, cut short", async () => {
        await open(failed("unreachable", {status: 502, body: "x".repeat(5000)}))
        const shown = document.body.textContent?.match(/x{10,}/)?.[0] ?? ""
        expect(text()).toContain("502")
        expect(shown.length).toBeGreaterThan(0)
        expect(shown.length).toBeLessThanOrEqual(300)
    })

    it("says that it sets up the connection while a key is checked", async () => {
        await open(state({status: "verifying", authMode: "api_key"}))
        expect(text()).toContain("Setting up the connection…")
        expect(button("Open the window again")).toBeUndefined()
        expect(control("Name")).toBeFalsy()
    })

    it("keeps the answer folded when the line names the cause", async () => {
        await open(failed("not_an_mcp_server", {status: 404, body: "no such page"}))
        expect(text()).not.toContain("no such page")
        await press(document.querySelector('[aria-label="Show response"]'))
        expect(text()).toContain("no such page")
        expect(document.querySelector('[aria-label="Hide response"]')).not.toBeNull()
    })
})

describe("the project's secrets did not load", () => {
    it("says so with Retry in the place of the secret select", async () => {
        const refetch = vi.fn()
        // One stub answers every read here: an empty list whose query failed.
        vault.current = Object.assign([], {data: undefined, errorUpdateCount: 1, refetch})
        await open(
            state({status: "naming", url: "https://a.test", name: "Axiom", probe: KEY_PROBE}),
        )
        expect(text()).toContain("Could not load secrets.")
        expect(text()).not.toContain("Select a project secret")
        await press(button("Retry"))
        expect(refetch).toHaveBeenCalledOnce()
    })
})

describe("a server that signs in with OAuth", () => {
    const ownApp = {
        ...OAUTH_PROBE,
        auth: {...OAUTH_PROBE.auth, registration: "unavailable" as const},
    }

    it("warns about the older transport and still connects", async () => {
        await open(oauth({probe: {...OAUTH_PROBE, legacy_transport_suspected: true}}))
        expect(text()).toContain("older SSE transport")
        expect(button("Connect")?.disabled).toBe(false)
    })

    it("needs an app of the person's own when the server registers no clients", async () => {
        await open(oauth({probe: ownApp}))
        // With no scopes there is nothing optional left, so there is no Advanced.
        expect(button("Advanced")).toBeUndefined()
        expect(button("Connect")?.disabled).toBe(true)

        await open(oauth({probe: ownApp, oauthClientId: "app"}))
        expect(button("Connect")?.disabled).toBe(true)

        await open(oauth({probe: ownApp, oauthClientId: "app", oauthClientSecretId: "sec-1"}))
        expect(button("Connect")?.disabled).toBe(false)
    })

    it("asks for no secret for an app that sends none", async () => {
        await open(oauth({oauthClientId: "app", oauthClientAuthMethod: "none"}))
        await press(button("Advanced"))
        expect(control("Client authentication")).toBeTruthy()
        expect(control("Client secret")).toBeNull()
        expect(button("Connect")?.disabled).toBe(false)
    })

    it("selects the callback for a copy by hand where there is no clipboard", async () => {
        vi.stubGlobal("navigator", {...navigator, clipboard: undefined})
        const redirect = "http://api.example.test/gateways/mcps/connect/callback"
        await open(
            oauth({probe: {...OAUTH_PROBE, auth: {...OAUTH_PROBE.auth, redirect_uri: redirect}}}),
        )
        await press(button("Advanced"))
        await press(button("Copy"))
        expect(window.getSelection()?.toString()).toBe(redirect)
        expect(button("Copied")).toBeUndefined()
    })

    it("opens the provider's window inside the press, also on Try again", async () => {
        const opened = vi.fn(() => ({closed: false, close: vi.fn(), focus: vi.fn()}))
        vi.stubGlobal("open", opened)
        await open(oauth({status: "create_failed", error: "The server is down."}))
        await press(button("Try again"))
        expect(opened).toHaveBeenCalledTimes(1)
        expect(asked.submitName).toHaveBeenCalledTimes(1)
    })
})

describe("the wait for the provider's window", () => {
    it("Cancel goes back to the form, and leaves only when there is none", async () => {
        await open(oauth({status: "awaiting_consent"}))
        expect(text()).toContain("Waiting for Linear")
        await press(button("Cancel"))
        expect(asked.cancelConsent).toHaveBeenCalledTimes(1)

        const onClose = vi.fn()
        await open(oauth({status: "awaiting_consent", probe: null, authMode: "oauth"}), {onClose})
        await press(button("Cancel"))
        expect(onClose).toHaveBeenCalledTimes(1)
        expect(asked.cancelConsent).not.toHaveBeenCalled()
    })

    it("offers nothing to press while the connection is saved", async () => {
        await open(oauth({status: "saving"}))
        expect(button("Open the window again")).toBeUndefined()
        expect(text()).not.toContain("Waiting for Linear")
    })
})

describe("a server that wants a key", () => {
    const refused = (over: Partial<McpJourneyState> = {}) =>
        state({
            status: "verify_failed",
            url: "https://mcp.axiom.co/mcp",
            name: "Axiom",
            probe: {
                ...KEY_PROBE,
                auth: {...KEY_PROBE.auth, challenge_status: 401, challenge_schemes: ["DSN"]},
            },
            authMode: "api_key",
            failureStatus: 401,
            error: "unauthorized",
            ...over,
        })

    it("cannot connect until a secret is chosen", async () => {
        await open(refused({status: "naming", failureStatus: null, error: null}))
        expect(button("Connect")?.disabled).toBe(true)
    })

    it("points both refused fields at the status and the scheme the server asked for", async () => {
        await open(refused())
        for (const label of ["Header name", "Project secret"]) {
            expect(control(label)?.getAttribute("aria-invalid")).toBe("true")
            expect(describedText(control(label))).toContain("(401)")
            expect(describedText(control(label))).toContain("DSN")
        }
        expect(button("Try again")).toBeDefined()
    })

    it("says a server that let nobody in needs a key", async () => {
        await open(refused({authMode: "none"}))
        expect(text()).toContain("The server needs a key (401).")
    })

    it("reconnects with the binding and the secret the connection is saved with", async () => {
        await open(refused({status: "manual_auth", probe: null, endpointId: "e1", error: null}), {
            reconnect: {
                id: "e1",
                slug: "axiom",
                name: "Axiom",
                url: "https://mcp.axiom.co/mcp",
                authMode: "api_key",
                credentialBinding: {kind: "header", name: "X-Axiom", prefix: null},
                secretId: "sec-1",
            } as ConnectHarnessProps["reconnect"],
        })
        expect((control("Header name") as HTMLInputElement).value).toBe("X-Axiom")
        expect(control("Project secret")?.textContent).toContain("axiom_token")
        expect(button("Reconnect")?.disabled).toBe(false)
    })
})
