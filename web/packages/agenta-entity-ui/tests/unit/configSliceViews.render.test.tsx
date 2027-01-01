/**
 * The first configuration slice: the Instructions view (Cancel and Save), the Model view (a pick
 * applies at once), the integration view (removal by key), the connect view (writes the project
 * only), and the drawer container a host without a stack uses.
 */
import {act, createElement, useState} from "react"

import {
    ReportOpenViewItemContext,
    ViewDialogHost,
    ViewStackHost,
    useViewStack,
    type OpenViewItem,
    type ViewDef,
    type ViewTarget,
} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {atom, createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

import {
    integrationItemRef,
    removeIntegrationByRef,
    toolItemRef,
} from "../../src/DrillInView/SchemaControls/agentTemplate/configItemRef"
import {configItemView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/configItemView"
import {instructionsView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/instructionsView"
import {integrationConnectView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/integrationConnectView"
import {integrationView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/integrationView"
import {modelView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/modelView"

import {
    byText,
    change,
    click,
    currentCrumb,
    findByText,
    findCurrentCrumb,
    keyDown,
    waitFor,
} from "./domHelpers"

// One atom per key, as the real atom family keeps (a new atom per render would loop).
const detailAtoms = new Map<string, ReturnType<typeof atom>>()
const detailAtom = (key: string) => {
    if (!detailAtoms.has(key)) {
        const name = key === "github" ? "GitHub" : "Zendesk"
        detailAtoms.set(
            key,
            atom({
                data: {integration: {name, auth_schemes: ["oauth"]}},
                isError: false,
                refetch: () => undefined,
            }),
        )
    }
    return detailAtoms.get(key)!
}

const {writer, created, models, accounts, setup} = vi.hoisted(() => ({
    setup: {
        requirements: null as unknown[] | null,
        refresh: null as unknown as (connection: unknown) => Promise<void>,
    },
    writer: {
        agent: {} as Record<string, unknown>,
        schema: null,
        revisionId: "rev-1",
        readOnly: false,
        update: null as unknown as (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ) => boolean,
        save: async (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ): Promise<boolean> => writer.update(next),
        loaded: true,
    },
    /** What the model list offers: one model, unless a test signs everything out. */
    models: {groups: [] as unknown[], connections: [] as unknown[]},
    created: {
        calls: [] as unknown[],
        data: {} as Record<string, unknown>,
        failWith: null as unknown,
    },
    accounts: {project: {} as Record<string, unknown>, personal: {} as Record<string, unknown>},
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigWriter: () => writer,
    }),
)

// The shared Markdown editor is a Lexical editor; a textarea stands in for it here.
vi.mock("../../src/DrillInView/SchemaControls/MarkdownEditor", () => ({
    MarkdownEditor: ({value, onChange}: {value: string; onChange: (next: string) => void}) =>
        createElement("textarea", {
            "aria-label": "AGENTS.md",
            value,
            onChange: (e: {target: {value: string}}) => onChange(e.target.value),
        }),
}))

// The candidates come from the vault and the harness catalog; one model stands in for them.
vi.mock("../../src/DrillInView/SchemaControls/agentTemplate/useModelPicker", () => ({
    useModelPicker: () => ({
        ...models,
        picked: {modelId: null, key: null},
        status: "ready",
        retry: () => undefined,
        retrying: false,
        beforeProviderView: () => undefined,
    }),
}))

vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    // One atom per key, as the real atom family keeps.
    toolIntegrationDetailQueryFamily: (key: string) => detailAtom(key),
    useToolIntegrationDetail: (key: string) => ({
        integration: key
            ? {name: key === "github" ? "GitHub" : "Zendesk", auth_schemes: ["oauth"]}
            : null,
    }),
    useToolConnectionsQuery: () => ({connections: [], ...accounts.project}),
    usePersonalToolConnections: () => ({connections: [], ...accounts.personal}),
    useToolIntegrationCatalog: () => ({actions: [], complete: true, isLoading: false, error: null}),
    createToolConnection: async (body: unknown) => {
        created.calls.push(body)
        if (created.failWith) throw created.failWith
        return {connection: {id: "c1", data: created.data}}
    },
    fetchToolConnection: async () => ({
        connection: {id: "c1", flags: {is_active: true, is_valid: true}},
    }),
    invalidateToolConnections: () => undefined,
}))

vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const requirements = atom(() => setup.requirements)
    return {
        ...(await importOriginal<typeof import("@agenta/entities/workflow")>()),
        agentRequirementsAtomFamily: () => requirements,
    }
})
vi.mock("../../src/gatewayTool/hooks/useRefreshToolConnection", () => ({
    useRefreshToolConnection: () => setup.refresh,
}))

vi.mock("@agenta/entities/project", () => ({fetchProject: async () => ({project_name: "Acme"})}))

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}
const PROJECT: ViewTarget = {kind: "project"}

/** A root with one button that opens `view` in the stack. */
const Opener = <P,>({view, params, target}: {view: ViewDef<P>; params: P; target: ViewTarget}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, params, target)}>open</button>
}

let root: Root
let host: HTMLDivElement
const mount = async (element: ReturnType<typeof createElement>) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={createStore()}>{element}</Provider>
            </QueryClientProvider>,
        ),
    )
}

/** What the stack last reported as the open item, as the builder's context reads it. */
let reported: OpenViewItem | null = null

const openIn = async <P,>(view: ViewDef<P>, params: P, target: ViewTarget) => {
    await mount(
        <ReportOpenViewItemContext.Provider value={(item) => (reported = item)}>
            <ViewStackHost rootTitle="Agent">
                <Opener view={view} params={params} target={target} />
            </ViewStackHost>
        </ReportOpenViewItemContext.Provider>,
    )
    await click(byText("open"))
}

const tools = () => (writer.agent.tools as unknown[]) ?? []
const zendesk = {
    type: "gateway_connection",
    connection: {provider: "composio", integration: "zendesk", slug: "acme-support"},
    permissions: {default: "allow"},
}
const github = {
    type: "gateway_connection",
    connection: {provider: "composio", integration: "github", slug: "gh"},
    permissions: {default: "allow"},
}

// The lazy view bodies load once up front, so a slow first import does not eat a test's timeout.
beforeAll(async () => {
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/IntegrationViewBody")
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/IntegrationConnectViewBody")
}, 60_000)

Element.prototype.scrollIntoView ??= () => undefined
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

/** "Remove from agent" is in the view's "···" menu, and it asks first. */
const removeFromAgent = async () => {
    const more = await findByText("", 'button[aria-label="More actions"]')
    await keyDown(more, "Enter")
    await click(await findByText("Remove from agent", "[role=menuitem] span"))
    return findByText("", "[role=alertdialog]")
}

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {instructions: {agents_md: "# Role"}, llm: {model: "claude-sonnet-5-5"}}
    writer.readOnly = false
    writer.loaded = true
    created.data = {}
    accounts.project = {}
    Object.assign(setup, {requirements: null, refresh: vi.fn(async () => {})})
    accounts.personal = {}
    models.connections = []
    models.groups = [
        {
            key: "anthropic",
            label: "Anthropic",
            options: [
                {
                    label: "Claude Opus 5.5",
                    value: "claude-opus-5-5",
                    metadata: {harness: "claude", mode: "agenta", provider: "anthropic"},
                },
            ],
        },
    ]
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
        return true
    })
    created.calls = []
    created.failWith = null
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Instructions view", () => {
    it("Save applies the text to the agent configuration and goes back", async () => {
        await openIn(instructionsView, {file: "AGENTS.md"}, AGENT)
        const editor = await findByText("", 'textarea[aria-label="AGENTS.md"]')
        expect(currentCrumb("Instructions")).toBeTruthy()
        await change(editor, "# Role\n\nTriage tickets.")
        await click(byText("Save"))
        expect(writer.update).toHaveBeenCalledTimes(1)
        expect(writer.agent.instructions).toEqual({agents_md: "# Role\n\nTriage tickets."})
        await waitFor(() => expect(document.querySelector("textarea")).toBeNull())
    })

    it("Cancel drops the edits and writes nothing", async () => {
        await openIn(instructionsView, {file: "AGENTS.md"}, AGENT)
        await change(await findByText("", "textarea"), "changed")
        await click(byText("Cancel"))
        expect(writer.update).not.toHaveBeenCalled()
        expect(document.querySelector("textarea")).toBeNull()
    })
})

describe("a configuration that is not loaded", () => {
    it("shows no editor, so an empty file can never be saved", async () => {
        writer.agent = {}
        writer.loaded = false
        await openIn(instructionsView, {file: "AGENTS.md"}, AGENT)
        expect(await findByText("", '[aria-label="Loading instructions"]')).toBeTruthy()
        expect(document.querySelector("textarea")).toBeNull()
    })

    it("a save that writes nothing keeps the view and the edits", async () => {
        writer.update = vi.fn(() => false)
        await openIn(instructionsView, {file: "AGENTS.md"}, AGENT)
        await change(await findByText("", "textarea"), "changed")
        await click(byText("Save"))
        expect(writer.update).toHaveBeenCalledTimes(1)
        expect(document.querySelector("textarea")?.value).toBe("changed")
    })
})

describe("Tool view", () => {
    const search = {type: "web_search", max: null, size: "low"}
    const openTool = (tool: unknown) => openIn(configItemView, {item: toolItemRef(tool, 0)}, AGENT)

    it("saves a tool with a null setting, and keeps a change made elsewhere", async () => {
        writer.agent = {tools: [search]}
        await openTool(search)
        await change(await findByText("", 'input:not([type="number"])'), "high")
        // The builder changes another setting of the same tool meanwhile.
        writer.agent = {tools: [{...search, live: true}]}
        await click(byText("Save"))
        expect(tools()).toEqual([{...search, live: true, size: "high"}])
        await waitFor(() => expect(document.querySelector("input")).toBeNull())
    })

    it("a renamed function never reads as removed", async () => {
        const fn = {type: "function", function: {name: "weather"}}
        writer.agent = {tools: [fn]}
        await openTool(fn)
        await change(await findByText("", "input"), "forecast")
        await click(byText("Save"))
        expect(tools()).toMatchObject([{function: {name: "forecast"}}])
        expect(document.body.textContent).not.toContain("no longer")
    })
})

describe("Model view", () => {
    it("signed out only: Sign in, and every provider to connect", async () => {
        models.groups = [{key: "sub-1", label: "Claude", options: [], disabled: true}]
        models.connections = [{id: "sub-1", name: "Claude", kind: "claude", type: "subscription"}]
        await openIn(modelView, {}, AGENT)
        expect(await findByText("Sign in")).toBeTruthy()
        expect(await findByText("Connect")).toBeTruthy()
        expect(await findByText("OpenAI")).toBeTruthy()
    })

    it("a pick changes the configuration at once; the view has no Save and no Done", async () => {
        await openIn(modelView, {}, AGENT)
        expect(byText("Save")).toBeUndefined()
        await click(await findByText("Claude Opus 5.5"))
        expect(writer.agent.llm).toMatchObject({model: "claude-opus-5-5"})
        expect(writer.agent.harness).toMatchObject({kind: "claude"})
        expect(byText("Done")).toBeUndefined()
    })
})

describe("Integration view: an account that needs setup", () => {
    const needs = (reason: string, fix: object) => [
        {
            key: "app_connection:zendesk/acme-support",
            kind: "app_connection",
            label: "Zendesk",
            reference: {integration: "zendesk", slug: "acme-support"},
            reason,
            blocks_run: false,
            fix,
        },
    ]
    const item = {item: integrationItemRef({provider: "composio", integration: "zendesk"})}
    const connection = (slug: string, is_valid = true) => ({
        id: slug,
        slug,
        name: slug,
        provider_key: "composio",
        integration_key: "zendesk",
        flags: {is_active: true, is_valid},
    })

    it("a missing account shows what to do, offers only accounts that can run, and keeps the permissions", async () => {
        const saved = {
            type: "gateway_connection",
            connection: zendesk.connection,
            policy: {permissions: {default: "allow", tools: {}}},
        }
        writer.agent = {tools: [saved]}
        accounts.project = {connections: [connection("sales"), connection("signed-out", false)]}
        setup.requirements = needs("not_found", {})
        await openIn(integrationView, item, AGENT)
        await findByText("Choose a Zendesk account")
        expect(byText("Needs setup")).toBeTruthy()
        expect(byText("Default permission")).toBeUndefined()
        const select = [...document.querySelectorAll('[role="combobox"]')].at(-1)!
        await keyDown(select, "ArrowDown")
        const options = [...document.querySelectorAll('[role="option"]')]
        expect(options.map((option) => option.textContent)).not.toContain("signed-out")
        await click(options.find((option) => option.textContent === "sales"))
        expect(tools()).toEqual([{...saved, connection: {...saved.connection, slug: "sales"}}])
    })

    it("Reconnect follows the right to sign in, not the right to edit the agent", async () => {
        writer.agent = {tools: [zendesk]}
        writer.readOnly = true
        const signedOut = connection("acme-support", false)
        accounts.project = {connections: [signedOut]}
        setup.requirements = needs("needs_sign_in", {can_sign_in: true})
        await openIn(integrationView, item, AGENT)
        await findByText("Sign in to Zendesk again")
        await click(byText("Reconnect"))
        expect(setup.refresh).toHaveBeenCalledWith(signedOut)
    })

    it("a viewer who cannot sign in sees whom to ask, and no Reconnect", async () => {
        writer.agent = {tools: [zendesk]}
        accounts.project = {connections: [connection("acme-support", false)]}
        setup.requirements = needs("needs_sign_in", {
            can_edit_agent: true,
            can_sign_in: false,
            ask: {role: "project_admin"},
        })
        await openIn(integrationView, item, AGENT)
        await findByText("Ask a project admin to set this up.")
        expect(byText("Reconnect")).toBeUndefined()
    })
})

describe("Integration view", () => {
    it("removes by key: a builder save that added another integration above does not matter", async () => {
        writer.agent = {tools: [zendesk]}
        const ref = integrationItemRef({provider: "composio", integration: "zendesk"})
        // The list changed under the open view.
        const changed = [github, zendesk]
        expect(removeIntegrationByRef(changed, ref)).toEqual([github])
        // An unknown key removes nothing.
        expect(
            removeIntegrationByRef(changed, {
                list: "tools",
                key: "gateway_connection:composio:slack",
            }),
        ).toEqual(changed)
        expect(ref).toEqual({list: "tools", key: "gateway_connection:composio:zendesk"})
    })

    it("Remove from agent asks first, removes only this integration and keeps the connection", async () => {
        writer.agent = {tools: [github, zendesk]}
        await openIn(
            integrationView,
            {item: integrationItemRef({provider: "composio", integration: "zendesk"})},
            AGENT,
        )
        const dialog = await removeFromAgent()
        expect(dialog.textContent).toContain("Remove Zendesk from this agent?")
        expect(dialog.textContent).toContain("The connection stays in the project.")
        expect(writer.update).not.toHaveBeenCalled()
        await click(byText("Remove"))
        expect(tools()).toEqual([github])
        expect(created.calls).toEqual([])
    })

    const zendeskAccount = (account: string, slug: string) => ({
        ...zendesk,
        account,
        connection: {...zendesk.connection, slug},
    })

    it("follows a rename: the title names the new account and Remove takes off that entry", async () => {
        const other = zendeskAccount("other", "acme-other")
        writer.agent = {tools: [zendeskAccount("work", "acme-support"), other]}
        await openIn(
            integrationView,
            {
                item: integrationItemRef({
                    provider: "composio",
                    integration: "zendesk",
                    account: "work",
                }),
            },
            AGENT,
        )
        await findCurrentCrumb("Zendesk · work")
        await change(await findByText("", 'input[placeholder^="e.g."]'), "office")
        expect(tools()[0]).toMatchObject({account: "office"})
        await findCurrentCrumb("Zendesk · office")
        // The builder's context names the renamed entry by its new key.
        expect(reported).toEqual({
            list: "tools",
            key: "gateway_connection:composio:zendesk:office",
            name: "Zendesk · office",
        })
        await removeFromAgent()
        await click(byText("Remove"))
        expect(tools()).toEqual([other])
    })

    it("read only: the account name cannot be edited", async () => {
        writer.readOnly = true
        writer.agent = {
            tools: [zendeskAccount("work", "acme-support"), zendeskAccount("other", "acme-other")],
        }
        await openIn(
            integrationView,
            {
                item: integrationItemRef({
                    provider: "composio",
                    integration: "zendesk",
                    account: "work",
                }),
            },
            AGENT,
        )
        const input = await findByText("", 'input[placeholder^="e.g."]')
        expect((input as HTMLInputElement).disabled).toBe(true)
    })

    it("shows the removed state when the item left the agent", async () => {
        writer.agent = {tools: [github]}
        await openIn(
            integrationView,
            {item: integrationItemRef({provider: "composio", integration: "zendesk"})},
            AGENT,
        )
        expect(await findByText("This integration is no longer in the agent.")).toBeTruthy()
        expect(byText("GitHub")).toBeUndefined()
    })

    const legacy = (connection: string) => ({
        type: "gateway",
        provider: "composio",
        integration: "github",
        action: `GET_${connection.toUpperCase()}`,
        connection,
    })
    const openGithub = () =>
        openIn(
            integrationView,
            {item: integrationItemRef({provider: "composio", integration: "github"})},
            AGENT,
        )

    it("only shows an old-format integration; Convert is what rewrites it", async () => {
        writer.agent = {tools: [legacy("work")]}
        await openGithub()
        await findByText("Old format")
        expect(writer.update).not.toHaveBeenCalled()
        await click(byText("Convert"))
        expect(tools()).toEqual([expect.objectContaining({type: "gateway_connection"})])
    })

    it("offers no Convert when the old entries use two accounts", async () => {
        writer.agent = {tools: [legacy("work"), legacy("home")]}
        await openGithub()
        await findByText("Remove it and add each account again.")
        expect(byText("Convert")).toBeUndefined()
    })

    it.each([
        ["load", {isLoading: true}],
        ["did not load", {failed: true}],
    ])("does not call the account gone while the accounts %s", async (_, project) => {
        accounts.project = project
        writer.agent = {tools: [github]}
        await openGithub()
        await findByText("Shared account")
        expect(document.body.textContent).not.toContain("Not in project")
        expect(document.body.textContent).not.toContain("No shared account yet")
    })

    it("offers Retry when the accounts did not load", async () => {
        const refetch = vi.fn()
        accounts.project = {failed: true, refetch}
        writer.agent = {tools: [github]}
        await openGithub()
        await findByText("Could not load accounts.")
        await click(byText("Retry"))
        expect(refetch).toHaveBeenCalledOnce()
    })
})

describe("Connect view", () => {
    it("Connect creates the project connection and writes nothing to an agent", async () => {
        await openIn(integrationConnectView, {integrationKey: "github"}, PROJECT)
        expect(await findByText("Connect GitHub")).toBeTruthy()
        expect(currentCrumb("GitHub")).toBeTruthy()
        await click(byText("Connect"))
        await waitFor(() => expect(created.calls).toHaveLength(1))
        expect(writer.update).not.toHaveBeenCalled()
    })

    it("a taken name is said at the name, and a new name clears it", async () => {
        created.failWith = Object.assign(new Error("Conflict"), {statusCode: 409})
        await openIn(integrationConnectView, {integrationKey: "github"}, PROJECT)
        await findByText("Connect GitHub")
        await click(byText("Connect"))
        expect(await findByText("Pick a name no other connection uses")).toBeTruthy()
        expect(document.body.textContent).not.toContain("Couldn't start the connection")
        await change(document.querySelector('input[placeholder^="e.g."]')!, "Work GitHub")
        expect(byText("Pick a name no other connection uses")).toBeUndefined()
    })

    it("any other refusal does not blame the name", async () => {
        created.failWith = Object.assign(new Error("Unprocessable"), {statusCode: 422})
        await openIn(integrationConnectView, {integrationKey: "github"}, PROJECT)
        await findByText("Connect GitHub")
        await click(byText("Connect"))
        await waitFor(() => expect(created.calls).toHaveLength(1))
        expect(byText("Pick a name no other connection uses")).toBeUndefined()
    })

    it("waits for the provider's window with Cancel on, then leaves by itself", async () => {
        created.data = {redirect_url: "https://provider.example/sign-in"}
        const popup = {closed: false}
        vi.stubGlobal("open", () => popup)
        const onCreated = vi.fn()
        await openIn(integrationConnectView, {integrationKey: "github", onCreated}, PROJECT)
        await findByText("Connect GitHub")
        await click(byText("Connect"))
        await findByText("Finish signing in in the popup")
        expect(byText("Cancel")?.closest("button")?.disabled).toBe(false)
        // A person who cancels here adds nothing: the opener hears of it after the sign-in.
        expect(onCreated).not.toHaveBeenCalled()
        popup.closed = true
        await waitFor(() => expect(currentCrumb("GitHub")).toBeUndefined(), 3000)
        expect(onCreated).toHaveBeenCalledOnce()
        expect(created.calls).toHaveLength(1)
        vi.unstubAllGlobals()
    })

    const DialogHost = () => {
        const [open, setOpen] = useState(true)
        return open ? (
            <ViewDialogHost
                request={{
                    view: integrationConnectView,
                    params: {integrationKey: "github"},
                    target: PROJECT,
                }}
                onClosed={() => setOpen(false)}
            />
        ) : (
            <span>closed</span>
        )
    }

    it("in a dialog, back with the filled-in name untouched closes without asking", async () => {
        await mount(<DialogHost />)
        const name = await findByText("", 'input[placeholder="e.g. Support inbox"]')
        await keyDown(name, "Escape")
        await waitFor(() => expect(byText("closed")).toBeTruthy(), 2000)
        expect(document.querySelector('[data-testid="unsaved-changes-dialog"]')).toBeNull()
        expect(created.calls).toEqual([])
    })

    it("in a dialog, back after the name was changed asks; Discard closes and creates nothing", async () => {
        await mount(<DialogHost />)
        const name = await findByText("", 'input[placeholder="e.g. Support inbox"]')
        await change(name, "Work GitHub")
        await keyDown(name, "Escape")
        expect(await findByText("", '[data-testid="unsaved-changes-dialog"]')).toBeTruthy()
        await click(byText("Discard"))
        await waitFor(() => expect(byText("closed")).toBeTruthy(), 2000)
        expect(created.calls).toEqual([])
    })
})
