/**
 * The first configuration slice: the Instructions view (Cancel and Save), the Model view (a pick
 * applies at once), the integration view (removal by key), the connect view (writes the project
 * only), and the drawer container a host without a stack uses.
 */
import {act, createElement, useState} from "react"

import {
    ReportOpenViewItemContext,
    ViewDrawerHost,
    ViewFormActions,
    ViewStackHost,
    useViewStack,
    type OpenViewItem,
    type ViewChromeProps,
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
} from "../../src/DrillInView/SchemaControls/agentTemplate/itemKinds/tool"
import {instructionsView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/instructionsView"
import {integrationConnectView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/integrationConnectView"
import {integrationView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/integrationView"
import {modelView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/modelView"

import {byText, change, click, findByText, keyDown, waitFor} from "./domHelpers"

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

const {writer, created, setup} = vi.hoisted(() => ({
    writer: {
        agent: {} as Record<string, unknown>,
        schema: null,
        revisionId: "rev-1",
        readOnly: false,
        update: null as unknown as (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ) => void,
    },
    created: {calls: [] as unknown[], failWith: null as unknown},
    setup: {
        connections: [] as unknown[],
        requirements: null as unknown[] | null,
        refresh: null as unknown as (connection: unknown) => Promise<void>,
    },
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

// Today's model list: one pick button.
vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/sections/ModelHarnessSectionBody",
    () => ({
        ModelHarnessSectionBody: ({
            config,
            onChange,
        }: {
            config: Record<string, unknown>
            onChange: (next: Record<string, unknown>) => void
        }) =>
            createElement(
                "button",
                {onClick: () => onChange({...config, llm: {model: "claude-opus-5-5"}})},
                "Claude Opus 5.5",
            ),
    }),
)

vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    // One atom per key, as the real atom family keeps.
    toolIntegrationDetailQueryFamily: (key: string) => detailAtom(key),
    useToolIntegrationDetail: (key: string) => ({
        integration: key
            ? {name: key === "github" ? "GitHub" : "Zendesk", auth_schemes: ["oauth"]}
            : null,
    }),
    useToolConnectionsQuery: () => ({connections: setup.connections}),
    usePersonalToolConnections: () => ({connections: []}),
    useToolIntegrationCatalog: () => ({actions: [], complete: true, isLoading: false, error: null}),
    createToolConnection: async (body: unknown) => {
        created.calls.push(body)
        if (created.failWith) throw created.failWith
        return {connection: {id: "c1", data: {}}}
    },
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

const Chrome = ({crumbs, children, ...actions}: ViewChromeProps) => (
    <div>
        <nav>
            {crumbs.map((crumb, i) =>
                crumb.onSelect ? (
                    <button key={i} onClick={crumb.onSelect}>{`crumb:${crumb.title}`}</button>
                ) : (
                    <span key={i}>{`here:${crumb.title}`}</span>
                ),
            )}
        </nav>
        {children}
        <ViewFormActions {...actions} startRef={actions.footerStartRef} />
    </div>
)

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
            <ViewStackHost chrome={Chrome} rootTitle="Agent">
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

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {instructions: {agents_md: "# Role"}, llm: {model: "claude-sonnet-5-5"}}
    writer.readOnly = false
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
    })
    created.calls = []
    created.failWith = null
    Object.assign(setup, {connections: [], requirements: null, refresh: vi.fn(async () => {})})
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
        expect(byText("here:Instructions")).toBeTruthy()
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

describe("Model view", () => {
    it("a pick changes the configuration at once; the view has no Save and no Done", async () => {
        await openIn(modelView, {}, AGENT)
        expect(byText("Save")).toBeUndefined()
        await click(await findByText("Claude Opus 5.5"))
        expect(writer.agent.llm).toEqual({model: "claude-opus-5-5"})
        expect(byText("Done")).toBeUndefined()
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
        await click(await findByText("Remove from agent"))
        const dialog = await findByText("", '[data-testid="remove-from-agent-dialog"]')
        expect(dialog.textContent).toContain("Remove Zendesk from this agent?")
        expect(dialog.textContent).toContain("The connection stays in the project.")
        expect(writer.update).not.toHaveBeenCalled()
        await click(byText("Remove"))
        expect(tools()).toEqual([github])
        expect(created.calls).toEqual([])
    })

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
    const zendeskRef = {
        item: integrationItemRef({provider: "composio", integration: "zendesk"}),
    }

    const signedOut = {
        id: "c1",
        slug: "acme-support",
        provider_key: "composio",
        integration_key: "zendesk",
        flags: {is_active: true, is_valid: false},
    }

    it("a missing account shows what to do, and keeps the permissions for later", async () => {
        writer.agent = {tools: [zendesk]}
        setup.requirements = needs("not_found", {})
        await openIn(integrationView, zendeskRef, AGENT)
        await findByText("Choose a Zendesk account")
        expect(byText("Connect Zendesk")).toBeTruthy()
        expect(byText("Default permission")).toBeUndefined()
        expect(tools()).toEqual([zendesk])
    })

    it("Reconnect follows the right to sign in, not the right to edit the agent", async () => {
        writer.agent = {tools: [zendesk]}
        writer.readOnly = true
        setup.connections = [signedOut]
        setup.requirements = needs("needs_sign_in", {can_sign_in: true})
        await openIn(integrationView, zendeskRef, AGENT)
        await findByText("Sign in to Zendesk again")
        await click(byText("Reconnect"))
        expect(setup.refresh).toHaveBeenCalledWith(signedOut)
    })

    it("a viewer who cannot sign in sees whom to ask, and no Reconnect", async () => {
        writer.agent = {tools: [zendesk]}
        setup.connections = [signedOut]
        setup.requirements = needs("needs_sign_in", {
            can_edit_agent: true,
            can_sign_in: false,
            ask: {role: "project_admin"},
        })
        await openIn(integrationView, zendeskRef, AGENT)
        await findByText("Ask a project admin to set this up.")
        expect(byText("Reconnect")).toBeUndefined()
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
        expect(await findByText("here:Zendesk · work")).toBeTruthy()
        await change(await findByText("", 'input[placeholder^="e.g."]'), "office")
        expect(tools()[0]).toMatchObject({account: "office"})
        expect(await findByText("here:Zendesk · office")).toBeTruthy()
        // The builder's context names the renamed entry by its new key.
        expect(reported).toEqual({
            list: "tools",
            key: "gateway_connection:composio:zendesk:office",
            name: "Zendesk · office",
        })
        await click(await findByText("Remove from agent"))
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
})

describe("Connect view", () => {
    it("Connect creates the project connection and writes nothing to an agent", async () => {
        await openIn(integrationConnectView, {integrationKey: "github"}, PROJECT)
        expect(await findByText("Connect GitHub")).toBeTruthy()
        expect(byText("here:GitHub")).toBeTruthy()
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

    it("any other refusal keeps the general sentence", async () => {
        created.failWith = Object.assign(new Error("Unprocessable"), {statusCode: 422})
        await openIn(integrationConnectView, {integrationKey: "github"}, PROJECT)
        await findByText("Connect GitHub")
        await click(byText("Connect"))
        await waitFor(() =>
            expect(document.body.textContent).toContain("Couldn't start the connection"),
        )
        expect(byText("Pick a name no other connection uses")).toBeUndefined()
    })

    const DrawerHost = () => {
        const [open, setOpen] = useState(true)
        return open ? (
            <ViewDrawerHost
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

    it("in a drawer, back with the filled-in name untouched closes without asking", async () => {
        await mount(<DrawerHost />)
        const name = await findByText("", 'input[placeholder="e.g. My GitHub Account"]')
        await keyDown(name, "Escape")
        await waitFor(() => expect(byText("closed")).toBeTruthy(), 2000)
        expect(document.querySelector('[data-testid="unsaved-changes-dialog"]')).toBeNull()
        expect(created.calls).toEqual([])
    })

    it("in a drawer, back after the name was changed asks; Discard closes and creates nothing", async () => {
        await mount(<DrawerHost />)
        const name = await findByText("", 'input[placeholder="e.g. My GitHub Account"]')
        await change(name, "Work GitHub")
        await keyDown(name, "Escape")
        expect(await findByText("", '[data-testid="unsaved-changes-dialog"]')).toBeTruthy()
        await click(byText("Discard"))
        await waitFor(() => expect(byText("closed")).toBeTruthy(), 2000)
        expect(created.calls).toEqual([])
    })
})
