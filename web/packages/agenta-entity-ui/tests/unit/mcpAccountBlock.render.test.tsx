/** Whose sign-in an MCP server uses, when "Only me" can be picked, and the viewer's own sign-in. */
import {act, createElement} from "react"

import type {MCPEndpoint} from "@agenta/entities/mcpEndpoint"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {access, runsWithoutPerson} = vi.hoisted(() => ({
    access: {value: "on"},
    runsWithoutPerson: {value: false},
}))

vi.mock("@agenta/entities/mcpEndpoint", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/mcpEndpoint")>()),
    usePersonalMcpSignIn: () => ({
        pendingId: null,
        error: null,
        signIn: vi.fn(),
        signInWithToken: vi.fn(),
        signOut: vi.fn(),
    }),
}))

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtomValue: () => access.value,
}))

vi.mock("../../src/DrillInView/SchemaControls/agentTemplate/accounts/useRunsWithoutPerson", () => ({
    useRunsWithoutPerson: () => runsWithoutPerson.value,
}))

vi.mock("../../src/accounts/useItemAccount", () => ({useItemWorkflowId: () => "wf-1"}))

import {McpAccountBlock} from "../../src/DrillInView/SchemaControls/agentTemplate/accounts/McpAccountBlock"

const endpoint = (over: Partial<MCPEndpoint> = {}) =>
    ({
        id: "endpoint-1",
        slug: "linear",
        name: "linear",
        namespace: "custom",
        auth_mode: "oauth",
        user_sign_in: null,
        ...over,
    }) as unknown as MCPEndpoint

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let onChange: ReturnType<typeof vi.fn>

const render = async ({
    server = endpoint(),
    source = "user",
    disabled = false,
    signInRefused = false,
}: {
    server?: MCPEndpoint
    source?: "user" | "agent"
    disabled?: boolean
    signInRefused?: boolean
} = {}) => {
    onChange = vi.fn()
    await act(async () => {
        root.render(
            createElement(McpAccountBlock, {
                endpoint: server,
                source,
                onChange,
                context: {revisionId: "rev-1", agent: {}},
                disabled,
                signInRefused,
            }),
        )
    })
}

const text = () => document.body.textContent ?? ""
const radio = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((node) =>
        (node.textContent ?? "").includes(label),
    )

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    access.value = "on"
    runsWithoutPerson.value = false
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

describe("the account switch", () => {
    it("offers Only me and Project, and writes the pick at once", async () => {
        await render({source: "agent"})
        expect(text()).toContain("Everyone uses their own linear sign-in.")
        expect(text()).toContain("Everyone uses the sign-in of the project.")
        expect(radio("Project")?.getAttribute("aria-checked")).toBe("true")
        await act(async () => radio("Only me")!.click())
        expect(onChange).toHaveBeenCalledWith("user")
    })

    it("shows Only me but not pickable with personal accounts off, for a server with no sign-in, and with no server", async () => {
        access.value = "off"
        await render({source: "agent"})
        expect(radio("Only me")?.getAttribute("aria-disabled")).toBe("true")
        expect(radio("Project")?.getAttribute("aria-checked")).toBe("true")

        access.value = "on"
        await render({server: endpoint({auth_mode: "none"}), source: "agent"})
        expect(radio("Only me")).toBeUndefined()
        // No sign-in, no account to name: the whole block is gone.
        expect(host.firstChild).toBeNull()

        // A saved Personal on such a server still shows, so it can be changed back.
        await render({server: endpoint({auth_mode: "none"}), source: "user"})
        expect(radio("Only me")?.getAttribute("aria-checked")).toBe("true")

        await render({server: null as unknown as MCPEndpoint, source: "agent"})
        expect(radio("Only me")?.getAttribute("aria-disabled")).toBe("true")
    })

    it("keeps a saved Only me pickable when personal accounts are off", async () => {
        access.value = "off"
        await render({source: "user"})
        expect(radio("Only me")?.getAttribute("aria-checked")).toBe("true")
        expect(radio("Only me")?.getAttribute("aria-disabled")).toBeNull()
    })

    it("warns about runs without a person only when the agent has them", async () => {
        await render()
        expect(text()).not.toContain("have no account")
        runsWithoutPerson.value = true
        await render()
        expect(text()).toContain("have no account")
    })
})

describe("your sign-in", () => {
    it("asks a reader who has not signed in to sign in to the server", async () => {
        await render()
        expect(text()).toContain("Your sign-in")
        expect(text()).toContain("Not signed in yet")
        expect(text()).toContain("Sign in")
    })

    it("names the account the server gave, with Sign out", async () => {
        await render({
            server: endpoint({user_sign_in: {is_ready: true, account_name: "Lena at Acme"}}),
        })
        expect(text()).toContain("Lena at Acme")
        expect(text()).toContain("Sign out")
    })

    it("says Signed in when the server gave no name", async () => {
        await render({server: endpoint({user_sign_in: {is_ready: true}})})
        expect(text()).toContain("Signed in")
        expect(text()).toContain("Sign out")
    })

    it("shows an expired own sign-in with the sign-in button", async () => {
        await render({server: endpoint({user_sign_in: {is_ready: false}})})
        expect(text()).toContain("Expired")
        expect(text()).toContain("Sign in")
    })

    it("asks for a new token when the server refuses the saved one", async () => {
        const server = endpoint({auth_mode: "api_key", user_sign_in: {is_ready: true}})
        await render({server})
        expect(text()).toContain("Sign out")
        await render({server, signInRefused: true})
        expect(document.querySelector('[placeholder="Your token"]')).toBeTruthy()
        expect(text()).not.toContain("Sign in")
    })

    it("asks nothing of a reader who may not edit the agent", async () => {
        await render({disabled: true})
        expect(text()).not.toContain("Sign in")
        expect(text()).not.toContain("Not signed in yet")
    })
})
