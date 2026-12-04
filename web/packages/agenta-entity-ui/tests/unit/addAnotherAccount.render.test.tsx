/**
 * "Add as another account" in the agent's Add integration view. Another connection of an
 * integration the agent already has ADDS a second account under a name the author confirms; it no
 * longer swaps the connection of the existing entry.
 */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {connections} = vi.hoisted(() => ({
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
    useToolConnectionsQuery: () => ({connections}),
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

const mount = async (tools: unknown[]) => {
    const adding = {
        integrationRows: buildIntegrationRows(tools),
        onAddIntegration: vi.fn(),
        onAddAccount: vi.fn(),
        onAddPersonalIntegration: vi.fn(),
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
    vi.unstubAllGlobals()
})

describe("Add as another account", () => {
    it("prefills both names from the connection names and adds, never swaps", async () => {
        const adding = await mount([workEntry()])
        await click(button("Add as another account"))

        expect(nameInput()?.value).toBe("personal")
        expect(document.body.textContent).toContain(
            "The agent picks the account by this name. Gmail (work) gets the name work.",
        )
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
        await click(button("Add as another account"))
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
        await click(button("Add as another account"))
        await click(button("Cancel"))
        expect(nameInput()).toBeNull()
        expect(adding.onAddAccount).not.toHaveBeenCalled()
    })
})
