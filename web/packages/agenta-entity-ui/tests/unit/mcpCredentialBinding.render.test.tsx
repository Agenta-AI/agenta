/**
 * The key screen's binding fields: Send as, Prefix, the preview line, and the Basic helper.
 *
 * Each case sets the fields and reads the fields and the preview back. The Basic helper
 * must hand the "New secret" form one value, base64 of `username:password`, and keep neither
 * half.
 */
import {act, createElement} from "react"

import {detectedAuthMode, type McpJourneyState} from "@agenta/entities/mcpEndpoint"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {useMcpConnectJourney, createSecret} = vi.hoisted(() => ({
    useMcpConnectJourney: vi.fn(),
    createSecret: vi.fn(),
}))

vi.mock("@agenta/entities/mcpEndpoint", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/mcpEndpoint")>()),
    useMcpConnectJourney,
}))

vi.mock("@agenta/shared/api", () => ({getAgentaApiUrl: () => "https://api.example.test"}))

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtomValue: () => [],
    useSetAtom: () => async () => undefined,
}))

import {ConnectHarness} from "./mcpConnectHarness"

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

const DATAFORSEO_PROBE = {
    reachable: true,
    server_name: "mcp.dataforseo.com",
    auth: {mode: "oauth" as const, scopes_offered: [], challenge_schemes: ["Bearer"]},
}

const keyScreen: McpJourneyState = {
    status: "naming",
    url: "https://mcp.dataforseo.com/v3/mcp",
    name: "mcp.dataforseo.com",
    nameTouched: false,
    probe: DATAFORSEO_PROBE,
    savedUrlProbe: null,
    authMode: "api_key",
    authModeTouched: true,
    oauthOffered: detectedAuthMode(DATAFORSEO_PROBE) === "oauth",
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
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const open = async (state: McpJourneyState = keyScreen) => {
    useMcpConnectJourney.mockReturnValue({
        state,
        popupName: "mcp_consent",
        expectsConsent: false,
        setUrl: vi.fn(),
        editUrl: vi.fn(),
        submitUrl: vi.fn(),
        setName: vi.fn(),
        selectAuthMode: vi.fn(),
        submitName: vi.fn(),
        toggleScope: vi.fn(),
        submitScopes: vi.fn(),
        startScopeDiscovery: vi.fn(),
        submitManualCredential: vi.fn(),
        skipAuthentication: vi.fn(),
        finish: vi.fn(() => new Promise(() => undefined)),
        cancel: vi.fn(),
        cancelConsent: vi.fn(),
        retry: vi.fn(),
        abandonAttempt: vi.fn(),
    })
    await act(async () => {
        root.render(createElement(ConnectHarness, {onClose: vi.fn(), onCreateSecret: createSecret}))
    })
}

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ").trim()

const labelled = (label: string) => {
    const node = [...document.querySelectorAll("label")].find((candidate) =>
        candidate.textContent?.trim().startsWith(label),
    )
    const id = node?.getAttribute("for")
    return (id ? document.getElementById(id) : null) as HTMLInputElement | null
}

const button = (label: string) =>
    [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === label)

const press = async (label: string) => {
    await act(async () => {
        button(label)?.dispatchEvent(new MouseEvent("click", {bubbles: true}))
    })
}

/** Open a Radix select the way the keyboard does, then pick the option whose label starts here. */
const choose = async (trigger: Element | null, option: string) => {
    expect(trigger).toBeTruthy()
    await act(async () =>
        trigger!.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true})),
    )
    const item = [...document.querySelectorAll('[role="option"]')].find((node) =>
        node.textContent?.startsWith(option),
    )
    expect(item).toBeTruthy()
    await act(async () => (item as HTMLElement).click())
}

const type = async (field: HTMLInputElement | null, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    await act(async () => {
        setter?.call(field, value)
        field?.dispatchEvent(new Event("input", {bubbles: true}))
    })
}

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.hasPointerCapture = () => false
    createSecret.mockReset()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vi.unstubAllGlobals()
})

describe("the binding fields", () => {
    it("starts a Bearer server at Authorization with Bearer, and previews it", async () => {
        await open()

        expect(labelled("Header name")?.value).toBe("Authorization")
        expect(labelled("Prefix")?.textContent).toBe("Bearer")
        expect(text()).toContain("Sent as Authorization: Bearer ••••")
    })

    it("fills Basic, explains it, and shows the helper", async () => {
        await open()
        await choose(labelled("Prefix"), "Basic")

        expect(labelled("Header name")?.value).toBe("Authorization")
        expect(labelled("Prefix")?.textContent).toBe("Basic")
        expect(text()).toContain("Sent as Authorization: Basic ••••")
        expect(labelled("Username")).toBeTruthy()
        // The server asked for Bearer and the prefix now says Basic, so the screen says so.
        expect(text()).toContain("This server asked for the Bearer scheme.")
    })

    it("empties the name for a custom header and sends the bare value", async () => {
        await open()
        await choose(labelled("Prefix"), "None")
        await type(labelled("Header name"), "")

        expect(labelled("Header name")?.value).toBe("")
        expect(labelled("Prefix")?.textContent).toBe("None")
        expect(text()).not.toContain("Sent as")
        // A key cannot be sent under no name.
        expect(button("Connect")?.disabled).toBe(true)

        await type(labelled("Header name"), "CONTEXT7_API_KEY")

        expect(text()).toContain("Sent as CONTEXT7_API_KEY: ••••")
    })

    it("sends a query parameter, named as one", async () => {
        await open()
        await choose(labelled("Send as"), "Query parameter")

        expect(labelled("Send as")?.textContent).toBe("Query parameter")
        expect(labelled("Header name")).toBeNull()
        // A query value takes no prefix, so there is nothing to pick.
        expect(labelled("Prefix")).toBeNull()
        await type(labelled("Parameter name"), "exaApiKey")

        expect(text()).toContain("Sent as ?exaApiKey=••••")
    })
})

describe("the Basic helper", () => {
    it("encodes username:password once and hands one value to the form", async () => {
        await open()
        await choose(labelled("Prefix"), "Basic")

        expect(button("Create secret")?.disabled).toBe(true)
        await type(labelled("Username"), "login@example.com")
        await type(labelled("Password"), "test-password-one")
        await press("Create secret")

        expect(createSecret.mock.calls[0]?.[0].value).toBe(
            btoa("login@example.com:test-password-one"),
        )
        // Neither half is kept once the value is handed over.
        expect(labelled("Username")?.value).toBe("")
        expect(labelled("Password")?.value).toBe("")
    })

    it("refuses a colon in the username, which Basic would read as the end of it", async () => {
        await open()
        await choose(labelled("Prefix"), "Basic")

        await type(labelled("Username"), "team:user")
        await type(labelled("Password"), "test-password-one")

        expect(text()).toContain("A username cannot contain a colon.")
        expect(button("Create secret")?.disabled).toBe(true)
    })

    it("takes a colon in the password, which Basic keeps whole", async () => {
        await open()
        await choose(labelled("Prefix"), "Basic")

        await type(labelled("Username"), "team-user")
        await type(labelled("Password"), "pass:word")
        await press("Create secret")

        expect(text()).not.toContain("A username cannot contain a colon.")
        expect(createSecret.mock.calls[0]?.[0].value).toBe(btoa("team-user:pass:word"))
    })

    it("is not offered for any other prefix", async () => {
        await open()

        expect(labelled("Username")).toBeNull()
    })
})

describe("a key in the URL", () => {
    // Firecrawl takes the key as a path segment. The address was submitted with `{secret}`,
    // so nothing has been checked yet and the key screen is where it is checked.
    const firecrawl: McpJourneyState = {
        ...keyScreen,
        url: "https://mcp.firecrawl.dev/{secret}/v2/mcp",
        name: "mcp.firecrawl.dev",
        probe: null,
        oauthOffered: false,
    }

    it("starts on In the URL, with no name to fill and the address under it", async () => {
        await open(firecrawl)

        expect(labelled("Send as")?.textContent).toBe("In the URL")
        expect(labelled("Header name")).toBeNull()
        expect(labelled("Parameter name")).toBeNull()
        expect(labelled("Prefix")).toBeNull()
        expect(labelled("Server URL")?.value).toBe(firecrawl.url)
        expect(text()).not.toContain("Sent as")
    })

    it("claims nothing about an address it has not checked", async () => {
        await open(firecrawl)

        expect(text()).not.toContain("Reachable")
    })

    it("says why None cannot connect a placeholder address", async () => {
        await open({...firecrawl, authMode: "none"})

        expect(text()).toContain(
            "Only an API key can replace {secret} in the URL. Choose API key, or remove {secret} from the URL.",
        )
        expect(button("Connect")?.disabled).toBe(true)
    })

    it("says why OAuth cannot connect a placeholder address", async () => {
        await open({...firecrawl, authMode: "oauth", oauthOffered: true})

        expect(text()).toContain(
            "Only an API key can replace {secret} in the URL. Choose API key, or remove {secret} from the URL.",
        )
    })

    it("says why an address with two placeholders cannot connect", async () => {
        await open({...firecrawl, url: "https://mcp.firecrawl.dev/{secret}/{secret}/mcp"})

        expect(text()).toContain(
            "The URL needs exactly one {secret} in its path for the secret to replace.",
        )
        expect(button("Connect")?.disabled).toBe(true)
    })

    it("asks for In the URL when another binding meets the placeholder", async () => {
        await open(firecrawl)
        await choose(labelled("Send as"), "Header")

        expect(text()).toContain("This URL contains {secret}. Set Send as to In the URL.")
        expect(button("Connect")?.disabled).toBe(true)
    })
})
