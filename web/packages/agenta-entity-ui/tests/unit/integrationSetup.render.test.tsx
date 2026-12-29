/**
 * The account part of an integration whose saved shared account is not in the project: it never
 * offers the missing account, and it always offers a way to connect one.
 */
import {act, createElement} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {query} = vi.hoisted(() => ({
    query: {connections: [] as unknown[], isLoading: false, error: null as Error | null},
}))

vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    useToolConnectionsQuery: () => ({...query, count: 0, refetch: vi.fn()}),
    usePersonalToolConnections: () => ({connections: []}),
    useToolIntegrationDetail: () => ({integration: {name: "LinkedIn", logo: null}}),
}))
vi.mock("@agenta/entities/secret", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<typeof import("@agenta/entities/secret")>()),
        personalAccountsAccessAtom: atom(() => "on"),
    }
})

import {IntegrationAccountBlock} from "../../src/DrillInView/SchemaControls/agentTemplate/accounts/IntegrationAccountBlock"

import {byText, click, keyDown} from "./domHelpers"

const connection = (slug: string, flags = {is_active: true, is_valid: true}) => ({
    id: slug,
    slug,
    name: slug,
    provider_key: "composio",
    integration_key: "linkedin",
    flags,
})

let host: HTMLDivElement
let root: Root
const onConnect = vi.fn()
const onChange = vi.fn()

const render = (disabled = false) =>
    act(async () =>
        root.render(
            createElement(
                Provider,
                {store: createStore()},
                createElement(IntegrationAccountBlock, {
                    target: {provider: "composio", integration: "linkedin"},
                    entry: {
                        provider: "composio",
                        integration: "linkedin",
                        connection: "linkedin-old",
                        accountSource: "agent",
                    } as never,
                    context: {revisionId: "rev-1", agent: {}},
                    onChange,
                    onConnect,
                    disabled,
                }),
            ),
        ),
    )
const select = () => document.querySelector('[role="combobox"]')

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.hasPointerCapture = () => false
    Object.assign(query, {connections: [], isLoading: false, error: null})
    onConnect.mockClear()
    onChange.mockClear()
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

describe("a shared account that is not in the project", () => {
    it("offers Connect when the project has no account of the app", async () => {
        await render()
        expect(select()).toBeNull()
        await click(byText("Connect LinkedIn"))
        expect(onConnect).toHaveBeenCalledWith("project")
    })

    it("offers the accounts that can run, and never the missing one", async () => {
        query.connections = [
            connection("marketing"),
            connection("signed-out", {is_active: true, is_valid: false}),
            connection("linkedin-old", {is_active: false, is_valid: true}),
        ]
        await render()
        expect(select()!.textContent).toContain("Choose an account")
        await keyDown(select()!, "ArrowDown")
        const options = [...document.querySelectorAll('[role="option"]')]
        expect(options.map((option) => option.textContent)).toEqual([
            "marketing",
            "Connect another shared account",
        ])
        await click(options[0])
        expect(onChange).toHaveBeenCalledWith({accountSource: "agent", slug: "marketing"})
    })

    it("shows no button to a viewer who cannot edit", async () => {
        await render(true)
        expect(byText("Connect LinkedIn")).toBeUndefined()
    })

    it("keeps the saved account while the project's accounts are not known", async () => {
        query.error = new Error("offline")
        query.connections = [connection("marketing")]
        await render()
        expect(select()!.textContent).toContain("linkedin-old")
    })
})
