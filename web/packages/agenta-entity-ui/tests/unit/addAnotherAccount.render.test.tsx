/**
 * "Add as another account" in the agent's Add integration view. Another connection of an
 * integration the agent already has ADDS a second account under a name the author confirms; it no
 * longer swaps the connection of the existing entry.
 */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {read, connections} = vi.hoisted(() => ({
    read: {failed: false, retrying: false, refetch: vi.fn()},
    connections: [
        {
            slug: "gmail-main-7mx",
            name: "Gmail (work)",
            integration_key: "gmail",
            provider_key: "composio",
            status: "ACTIVE",
            flags: {is_active: true, is_valid: true},
        },
        {
            slug: "gmail-secondary-xyz",
            name: "Gmail (personal)",
            integration_key: "gmail",
            provider_key: "composio",
            status: "ACTIVE",
            flags: {is_active: true, is_valid: true},
        },
    ],
}))

vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    useToolCatalogIntegrations: () => ({
        integrations: [],
        total: 0,
        hasNextPage: false,
        isFetchingNextPage: false,
        isLoading: false,
        requestMore: () => undefined,
        setCategory: () => undefined,
    }),
    useToolConnectionsQuery: () => ({
        connections: read.failed ? [] : connections,
        isLoading: read.failed,
        ...read,
    }),
    useToolCatalogCategories: () => ({categories: [], isLoading: false}),
    useToolIntegrationDetail: () => ({integration: {name: "Gmail", categories: []}}),
}))

import {IntegrationCatalog} from "../../src/DrillInView/SchemaControls/agentTemplate/IntegrationCatalog"
import {
    buildGatewayConnectionEntry,
    buildIntegrationRows,
} from "../../src/DrillInView/SchemaControls/toolUtils"

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const workEntry = (account?: string) =>
    buildGatewayConnectionEntry({
        provider: "composio",
        integration: "gmail",
        connection: "gmail-main-7mx",
        ...(account ? {account} : {}),
        permissions: {default: "allow", tools: {}},
    })

const mount = async (tools: unknown[], personalAccounts = false) => {
    const adding = {
        integrationRows: buildIntegrationRows(tools),
        personalAccounts,
        onAddIntegration: vi.fn(),
        onAddAccount: vi.fn(),
        onAddPersonalIntegration: vi.fn(),
        onRemoveIntegration: vi.fn(),
    }
    await act(async () => {
        root.render(createElement(IntegrationCatalog, {onConnect: vi.fn(), adding}))
    })
    return adding
}

const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
        (node) => node.getAttribute("aria-label") === label || node.textContent?.trim() === label,
    )

const click = async (node: Element | undefined) => {
    expect(node).toBeDefined()
    await act(async () => {
        ;(node as HTMLElement).click()
    })
}

/** The "+" of one row; every row of the app has the same label. */
const addAnother = (row: string) =>
    [...document.querySelectorAll<HTMLElement>("[data-slot=list-row]")]
        .find((node) => node.querySelector("[data-row-press]")?.textContent?.trim() === row)
        ?.querySelector('button[aria-label="Add as another account"]') ?? undefined

const nameInput = () => document.querySelector<HTMLInputElement>("input[placeholder^='e.g.']")

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    read.failed = false
    vi.unstubAllGlobals()
})

describe("the project's connections did not load", () => {
    it("says so with Retry, and names no app of the agent as missing", async () => {
        read.failed = true
        await mount([workEntry()])
        expect(document.body.textContent).toContain("Could not load connections.")
        await click(button("Retry"))
        expect(read.refetch).toHaveBeenCalledOnce()
    })
})

describe("Add as another account", () => {
    it("prefills both names from the connection names and adds, never swaps", async () => {
        const adding = await mount([workEntry()])
        await click(addAnother("Gmail (personal)"))

        expect(nameInput()?.value).toBe("personal")
        expect(document.body.textContent).toContain("Gmail (work) gets the name work.")
        await click(button("Add account"))

        expect(adding.onAddIntegration).not.toHaveBeenCalled()
        expect(adding.onAddAccount).toHaveBeenCalledWith(
            {provider: "composio", integration: "gmail", account: "personal"},
            "gmail-secondary-xyz",
            "work",
        )
    })

    it("refuses a name another account of the app already uses", async () => {
        const adding = await mount([workEntry("personal")])
        await click(addAnother("Gmail (personal)"))
        // The prefill steps around the taken name.
        expect(nameInput()?.value).toBe("personal-2")

        const input = nameInput()!
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        await act(async () => {
            setValue.call(input, "personal")
            input.dispatchEvent(new Event("input", {bubbles: true}))
        })
        expect(document.body.textContent).toContain("Another Gmail account already uses this name.")
        await click(button("Add account"))
        expect(adding.onAddAccount).not.toHaveBeenCalled()
    })

    it("Cancel closes the form and writes nothing", async () => {
        const adding = await mount([workEntry()])
        await click(addAnother("Gmail (personal)"))
        await click(button("Cancel"))
        // Closed: the collapse keeps the content until its motion ends, and takes it out of reach.
        const input = nameInput()
        expect(input === null || input.closest("[inert]") !== null).toBe(true)
        expect(adding.onAddAccount).not.toHaveBeenCalled()
    })

    it("closes the form when another entry starts using the connection", async () => {
        const adding = await mount([workEntry()])
        await click(addAnother("Gmail (personal)"))
        expect(nameInput()).not.toBeNull()

        const personalEntry = buildGatewayConnectionEntry({
            provider: "composio",
            integration: "gmail",
            connection: "gmail-secondary-xyz",
            account: "personal",
            permissions: {default: "allow", tools: {}},
        })
        await act(async () => {
            root.render(
                createElement(IntegrationCatalog, {
                    onConnect: vi.fn(),
                    adding: {
                        ...adding,
                        integrationRows: buildIntegrationRows([workEntry("work"), personalEntry]),
                    },
                }),
            )
        })
        expect(nameInput()).toBeNull()
        expect(adding.onAddAccount).not.toHaveBeenCalled()
    })
})

describe("Add a per-person entry as another account", () => {
    const personalButton = () => addAnother("Gmail")

    it("adds a per-person entry next to the shared one and names the shared one", async () => {
        const adding = await mount([workEntry()], true)
        await click(personalButton())

        expect(adding.onAddAccount).not.toHaveBeenCalled()
        expect(adding.onAddPersonalIntegration).toHaveBeenCalledWith(
            {provider: "composio", integration: "gmail"},
            "work",
        )
    })

    it("is not offered again once the agent has a per-person entry", async () => {
        const personal = buildGatewayConnectionEntry({
            provider: "composio",
            integration: "gmail",
            connection: "",
            accountSource: "user",
            account: "home",
            permissions: {default: "allow", tools: {}},
        })
        await mount([workEntry("work"), personal], true)
        expect(personalButton()).toBeUndefined()
    })

    it("is not offered when personal accounts are off", async () => {
        await mount([workEntry()])
        expect(personalButton()).toBeUndefined()
    })
})
