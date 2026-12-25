/**
 * "Add integration" in the agent editor: Connect opens the connect form with "Who can use it" as
 * Settings asks it, and the catalog adds the connection the form made, and only that one.
 */
import {act, createElement} from "react"

import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider, type PrimitiveAtom} from "jotai"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {accessAtom, catalog, personal, writer} = vi.hoisted(() => ({
    personal: {connections: [] as unknown[]},
    // Stable across renders, as the real query's data is.
    catalog: {
        integrations: [{key: "gmail", name: "Gmail", auth_schemes: ["oauth"]}],
        connections: [] as unknown[],
        categories: [] as unknown[],
    },
    accessAtom: {current: null as unknown as PrimitiveAtom<string>},
    writer: {agent: {} as Record<string, unknown>, update: (() => undefined) as unknown},
}))

vi.mock("@agenta/entities/secret", async () => {
    const {atom} = await import("jotai")
    accessAtom.current = atom("on")
    return {personalAccountsAccessAtom: accessAtom.current}
})

vi.mock("@agenta/entities/project", () => ({
    fetchProject: async () => ({project_name: "Support"}),
}))

vi.mock("@agenta/entities/workflow", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/workflow")>()),
    invalidateAgentRequirements: () => undefined,
}))

vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    useToolCatalogIntegrations: () => ({
        integrations: catalog.integrations,
        total: 1,
        hasNextPage: false,
        isFetchingNextPage: false,
        isLoading: false,
        requestMore: () => undefined,
        setCategory: () => undefined,
    }),
    useToolConnectionsQuery: () => ({connections: catalog.connections}),
    usePersonalToolConnections: () => ({connections: personal.connections}),
    useToolCatalogCategories: () => ({categories: catalog.categories, isLoading: false}),
    useToolIntegrationDetail: () => ({integration: {name: "Gmail", categories: []}}),
}))

// The add view's body is rendered alone here, with a push spy in place of its stack.
vi.mock("@agenta/ui/view-stack", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/ui/view-stack")>()),
    useViewTitle: () => undefined,
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigWriter: () => writer,
    }),
)

import {IntegrationCatalog} from "../../src/DrillInView/SchemaControls/agentTemplate/IntegrationCatalog"
import IntegrationAddViewBody from "../../src/DrillInView/SchemaControls/agentTemplate/views/IntegrationAddViewBody"
import {integrationConnectView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/integrationConnectView"

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const onAddIntegration = vi.fn()
const onAddPersonalIntegration = vi.fn()
const onConnect = vi.fn()

const render = async (element: ReturnType<typeof createElement>, store = createStore()) => {
    await act(async () => {
        root.render(
            createElement(
                QueryClientProvider,
                {client: new QueryClient()},
                createElement(Provider, {store}, element),
            ),
        )
    })
}

const catalogElement = () =>
    createElement(IntegrationCatalog, {
        adding: {
            integrationRows: [],
            onAddIntegration,
            onAddAccount: vi.fn(),
            onAddPersonalIntegration,
            onRemoveIntegration: vi.fn(),
        },
        onConnect,
    })

const clickConnect = async () => {
    const connect = [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
        /^(Connect )?Gmail$/.test(node.getAttribute("aria-label") ?? node.textContent ?? ""),
    )
    await act(async () => connect!.click())
}

const valid = {is_active: true, is_valid: true}

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    catalog.connections = []
    personal.connections = []
    onAddIntegration.mockClear()
    onAddPersonalIntegration.mockClear()
    onConnect.mockClear()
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

describe("Add integration: Connect, then attach", () => {
    it("pushes the connect view with the target project, asking who can use it when the switch is on", async () => {
        const push = vi.fn(async () => true)
        const store = createStore()
        store.set(accessAtom.current, "on")
        await render(
            createElement(IntegrationAddViewBody, {
                params: {},
                target: {kind: "agent_draft", revisionId: "rev-1"},
                nav: {
                    depth: 1,
                    push,
                    replace: async () => true,
                    back: async () => true,
                    cancel: () => undefined,
                },
            }),
            store,
        )
        await clickConnect()
        expect(push).toHaveBeenCalledWith(
            integrationConnectView,
            expect.objectContaining({integrationKey: "gmail", owners: ["user", "project"]}),
            {kind: "project"},
        )
    })

    it("does not ask who can use it when personal accounts are off", async () => {
        const push = vi.fn(async () => true)
        const store = createStore()
        store.set(accessAtom.current, "off")
        await render(
            createElement(IntegrationAddViewBody, {
                params: {},
                target: {kind: "agent_draft", revisionId: "rev-1"},
                nav: {
                    depth: 1,
                    push,
                    replace: async () => true,
                    back: async () => true,
                    cancel: () => undefined,
                },
            }),
            store,
        )
        await clickConnect()
        expect(push.mock.calls[0][1]).toMatchObject({integrationKey: "gmail", owners: undefined})
    })

    /** Clicks Connect and returns the form's "made a connection" callback. */
    const connectAndCreate = async () => {
        await render(catalogElement())
        await clickConnect()
        expect(onConnect).toHaveBeenCalledWith("gmail", expect.any(Function))
        return onConnect.mock.calls[0][1] as (created: {slug: string; owner: string}) => void
    }

    it("adds the connection the form made once it is valid, as a separate write", async () => {
        const created = await connectAndCreate()
        await act(async () => created({slug: "gmail-1", owner: "project"}))
        // The connection exists before its sign-in finishes: not yet.
        catalog.connections = [
            {
                slug: "gmail-1",
                integration_key: "gmail",
                provider_key: "composio",
                flags: {is_active: true},
            },
        ]
        await render(catalogElement())
        expect(onAddIntegration).not.toHaveBeenCalled()

        catalog.connections = [
            {slug: "gmail-1", integration_key: "gmail", provider_key: "composio", flags: valid},
        ]
        await render(catalogElement())
        expect(onAddIntegration).toHaveBeenCalledWith(
            {provider: "composio", integration: "gmail"},
            "gmail-1",
        )
    })

    it("a cancelled form adds nothing, even when another valid connection shows up", async () => {
        await connectAndCreate()
        catalog.connections = [
            {slug: "gmail-other", integration_key: "gmail", provider_key: "composio", flags: valid},
        ]
        await render(catalogElement())
        expect(onAddIntegration).not.toHaveBeenCalled()
        expect(onAddPersonalIntegration).not.toHaveBeenCalled()
    })

    it("Only me: the person's new connection sets each person's own account", async () => {
        const created = await connectAndCreate()
        await act(async () => created({slug: "mine", owner: "user"}))
        personal.connections = [{slug: "mine", integration_key: "gmail", flags: valid}]
        await render(catalogElement())
        // No existing entry to name: the second argument is empty.
        expect(onAddPersonalIntegration).toHaveBeenCalledWith(
            {provider: "composio", integration: "gmail"},
            undefined,
        )
        expect(onAddIntegration).not.toHaveBeenCalled()
    })
})

describe("the catalog with no agent (chat, playground, prompts)", () => {
    it("connects a project connection, without asking, even with personal accounts on", async () => {
        const push = vi.fn(async () => true)
        const store = createStore()
        store.set(accessAtom.current, "on")
        await render(
            createElement(IntegrationAddViewBody, {
                params: {},
                target: {kind: "project"},
                nav: {
                    depth: 1,
                    push,
                    replace: async () => true,
                    back: async () => true,
                    cancel: () => undefined,
                },
            }),
            store,
        )
        await clickConnect()
        expect(push).toHaveBeenCalledWith(
            integrationConnectView,
            expect.objectContaining({integrationKey: "gmail", owners: undefined}),
            {kind: "project"},
        )
    })

    it("a connected app is listed with no Add", async () => {
        catalog.connections = [
            {slug: "gmail-main", integration_key: "gmail", provider_key: "composio", flags: valid},
        ]
        await render(createElement(IntegrationCatalog, {onConnect}))
        // The row is there; only its Add is not.
        expect(document.body.textContent).toContain("Connected")
        expect(document.querySelector('[aria-label^="Add "]')).toBeNull()
    })
})

describe("an app with several connections and no agent", () => {
    it("lists each connection as its own row to manage, with no way to add", async () => {
        catalog.connections = [
            {
                slug: "gmail-work",
                name: "Work",
                integration_key: "gmail",
                provider_key: "composio",
                flags: valid,
            },
            {
                slug: "gmail-backup",
                name: "Backup",
                integration_key: "gmail",
                provider_key: "composio",
                flags: valid,
            },
        ]
        await render(createElement(IntegrationCatalog, {onConnect}))
        // One row per connection, each with its own menu; no app row to open first.
        expect(document.body.textContent).toContain("Work")
        expect(document.body.textContent).toContain("Backup")
        expect(document.querySelectorAll("[aria-haspopup=menu]")).toHaveLength(2)
        expect(document.querySelector('[aria-label^="Add "]')).toBeNull()
    })
})
