/**
 * MCP servers as views (F03 f4 to f6): "Add MCP server" adds a server and opens its view in
 * place; the server view shows an expired sign-in in its title with "Reconnect" and no banner,
 * and removes the server by its key after the list changed under the view.
 */
import {act, createElement} from "react"

import {PaneLayoutProvider, type PaneLayout} from "@agenta/ui/pane"
import {ViewStackHost, useViewStack, type ViewDef, type ViewTarget} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

import {
    buildMcpAgentItem,
    mcpItemRef,
    mcpReplacementOptions,
    readMcpAccountSource,
    removeMcpByRef,
    withMcpAccountSource,
} from "../../src/DrillInView/SchemaControls/agentTemplate/mcpRail"
import {mcpAddView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/mcpAddView"
import {mcpFixView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/mcpFixView"
import {mcpRepairView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/mcpRepairView"
import {mcpServerView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/mcpServerView"

import {
    byText,
    click,
    currentCrumb,
    findByText,
    findCurrentCrumb,
    keyDown,
    waitFor,
} from "./domHelpers"

Element.prototype.scrollIntoView ??= () => undefined
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const {writer, listeners, endpoints, needs, access, toolReads, deletes} = vi.hoisted(() => ({
    access: {value: "on"},
    deletes: [] as string[],
    toolReads: {
        count: 0,
        accountSources: [] as (string | undefined)[],
        failWith: null as string | null,
    },
    listeners: new Set<() => void>(),
    endpoints: {rows: [] as unknown[] | undefined},
    needs: {items: null as unknown[] | null},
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
    },
}))

// A writer that renders again on each write, as the real draft atom does.
vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => {
        const {useSyncExternalStore} = await import("react")
        const subscribe = (listener: () => void) => {
            listeners.add(listener)
            return () => void listeners.delete(listener)
        }
        return {
            ...(await original<object>()),
            useAgentConfigWriter: () => {
                useSyncExternalStore(subscribe, () => writer.agent)
                return writer
            },
        }
    },
)

vi.mock("@agenta/entities/mcpEndpoint", async (importOriginal) => {
    const original = await importOriginal<typeof import("@agenta/entities/mcpEndpoint")>()
    const {atom: jotaiAtom} = await import("jotai")
    const query = jotaiAtom(() => ({
        data: endpoints.rows,
        isPending: false,
        isSuccess: endpoints.rows !== undefined,
        isFetching: false,
    }))
    return {
        ...original,
        mcpEndpointsQueryAtom: query,
        refreshMcpEndpointsAtom: jotaiAtom(null, () => undefined),
        deleteMcpEndpointAtom: jotaiAtom(null, async (_get, _set, id: string) => {
            deletes.push(id)
        }),
        listMcpTools: async (
            _slug: string,
            _projectId?: string,
            options?: {accountSource?: string},
        ) => {
            toolReads.count += 1
            toolReads.accountSources.push(options?.accountSource)
            if (toolReads.failWith) {
                const {McpProtocolError} = await import("@agenta/entities/mcpEndpoint")
                throw new McpProtocolError("Sign in again.", toolReads.failWith)
            }
            return [
                {name: "list_issues", title: "List issues", annotations: {readOnlyHint: true}},
                {name: "create_issue", title: "Create issue", annotations: {readOnlyHint: false}},
            ]
        },
    }
})

vi.mock("@agenta/entities/secret", async (importOriginal) => {
    const {atom: jotaiAtom} = await import("jotai")
    return {
        ...(await importOriginal<typeof import("@agenta/entities/secret")>()),
        personalAccountsAccessAtom: jotaiAtom(() => access.value),
    }
})

// The no-person warning reads the agent's triggers, which this suite does not load.
vi.mock("../../src/DrillInView/SchemaControls/agentTemplate/accounts/useRunsWithoutPerson", () => ({
    useRunsWithoutPerson: () => false,
}))

vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const {atom: jotaiAtom} = await import("jotai")
    const forRevision = jotaiAtom(() => needs.items)
    const none = jotaiAtom(() => null)
    return {
        ...(await importOriginal<typeof import("@agenta/entities/workflow")>()),
        invalidateAgentRequirements: () => undefined,
        agentRequirementsAtomFamily: (revisionId: string) =>
            revisionId === "rev-1" ? forRevision : none,
    }
})

// The connect step stands in for itself: it shows what it was opened with, and its buttons
// finish the connection as each owner would.
vi.mock("../../src/DrillInView/SchemaControls/agentTemplate/views/McpConnectViewBody", async () => {
    const {createElement: h} = await import("react")
    interface Params {
        reconnect?: {slug: string} | null
        owners?: string[]
        onConnected?: (endpoint: Record<string, string>) => void
    }
    const finish = (params: Params, owner: string) =>
        h(
            "button",
            {
                onClick: () =>
                    params.onConnected?.({id: "id-new", slug: "new-server", name: "new", owner}),
            },
            `finish as ${owner}`,
        )
    return {
        default: ({params}: {params: Params}) =>
            h(
                "div",
                null,
                h("span", null, `connect step: ${params.reconnect?.slug ?? "new"}`),
                h("span", null, `owners: ${params.owners?.join(",") ?? "none"}`),
                finish(params, "user"),
                finish(params, "project"),
            ),
    }
})

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}

const endpoint = (slug: string, health: "healthy" | "expired") => ({
    id: `id-${slug}`,
    slug,
    name: slug,
    namespace: "custom",
    auth_mode: health === "healthy" ? "none" : "oauth",
    secret_id: health === "healthy" ? null : "secret-1",
    flags: {is_valid: health === "healthy"},
    data: {route: {base_url: `https://${slug}.example.com/mcp`}},
})

const Opener = <P,>({view, params}: {view: ViewDef<P>; params: P}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, params, AGENT)}>open</button>
}

let root: Root
let host: HTMLDivElement

const openIn = async <P,>(view: ViewDef<P>, params: P, layout: PaneLayout = {kind: "page"}) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={createStore()}>
                    <PaneLayoutProvider layout={layout}>
                        <ViewStackHost rootTitle="Agent">
                            {createElement(Opener<P>, {view, params})}
                        </ViewStackHost>
                    </PaneLayoutProvider>
                </Provider>
            </QueryClientProvider>,
        ),
    )
    await click(byText("open"))
}

/** Picks a row of the ··· menu that a button opens. */
const pickFromMenu = async (trigger: Element | null | undefined, label: string) => {
    await act(async () => {
        trigger?.dispatchEvent(
            new MouseEvent("pointerdown", {bubbles: true, cancelable: true, button: 0}),
        )
    })
    await click(await findByText(label, "[role='menuitem'], [role='menuitem'] *"))
}

/** Picks a value of a select, as the keyboard opens it. A help line can follow an option's title. */
const choose = async (trigger: Element | null, label: string) => {
    if (!trigger) throw new Error("no select")
    await keyDown(trigger, "ArrowDown")
    await click(
        [...document.querySelectorAll('[role="option"]')].find((option) =>
            option.textContent?.startsWith(label),
        ),
    )
}
const permissionOf = (tool: string) =>
    document.querySelector(`[aria-label="Permission for ${tool}"]`)
const defaultPermission = () => document.querySelector('[role="combobox"]:not([aria-label])')
const OTHERS_ASK = "Once one tool has a rule, all other tools ask."

const mcps = () => (writer.agent.mcps as Record<string, unknown>[]) ?? []
const linear = buildMcpAgentItem({slug: "linear", name: "linear"})
const docs = buildMcpAgentItem({slug: "docs-search", name: "docs-search"})

// The view bodies load lazily; loading them once here keeps each test inside its time limit.
beforeAll(async () => {
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/McpAddViewBody")
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/McpFixViewBody")
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/McpServerViewBody")
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/McpRepairViewBody")
}, 300_000)

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    endpoints.rows = [endpoint("linear", "healthy"), endpoint("docs-search", "healthy")]
    writer.agent = {mcps: [linear]}
    writer.readOnly = false
    needs.items = null
    deletes.length = 0
    access.value = "on"
    toolReads.failWith = null
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
        listeners.forEach((listener) => listener())
        return true
    })
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Add MCP server view", () => {
    it("adds a server with one click and opens its server view in place", async () => {
        await openIn(mcpAddView, {})
        await findCurrentCrumb("Add MCP server")
        await click(await findByText("", 'button[aria-label="Add to this agent"]'))
        expect(mcps().map((item) => item.name)).toEqual(["linear", "docs_search"])
        await findCurrentCrumb("docs-search")
        expect(currentCrumb("Add MCP server")).toBeUndefined()
    })

    it("takes a deleted server off the agent too, so no broken reference stays", async () => {
        await openIn(mcpAddView, {})
        await findCurrentCrumb("Add MCP server")
        const linearMenu = byText("linear")
            ?.closest("[data-slot=list-row]")
            ?.querySelector("[aria-label='Connection actions']")
        await pickFromMenu(linearMenu, "Delete")
        await click(
            await findByText(
                "Delete",
                "[role='alertdialog'] button, [role='alertdialog'] button *",
            ),
        )
        await waitFor(() => expect(deletes).toEqual(["id-linear"]))
        expect(mcps()).toEqual([])
    })
})

describe("Connect server, who can use it", () => {
    const added = () => mcps().find((item) => item.name === "new")

    it("asks for the owner, and an Only me sign-in starts on each person's own", async () => {
        await openIn(mcpAddView, {})
        await click(await findByText("Connect", "button"))
        await findByText("owners: user,project")
        await click(byText("finish as user"))
        expect(added()?.connection).toEqual({
            type: "gateway",
            namespace: "custom",
            slug: "new-server",
            account_source: "user",
        })
        expect(readMcpAccountSource(added())).toBe("user")
    })

    it("keeps one shared sign-in for Everyone", async () => {
        await openIn(mcpAddView, {})
        await click(await findByText("Connect", "button"))
        await click(await findByText("finish as project"))
        expect(added()?.connection).toEqual({
            type: "gateway",
            namespace: "custom",
            slug: "new-server",
        })
        expect(readMcpAccountSource(added())).toBe("agent")
    })

    it("does not ask with personal accounts off", async () => {
        access.value = "off"
        await openIn(mcpAddView, {})
        await click(await findByText("Connect", "button"))
        await findByText("owners: none")
    })
})

describe("Reconnect", () => {
    it("opens the reconnect step for the expired row it was pressed on", async () => {
        endpoints.rows = [endpoint("linear", "healthy"), endpoint("octolens", "expired")]
        await openIn(mcpAddView, {})
        await click(await findByText("Reconnect"))
        await findByText("connect step: octolens")
    })

    it("opens the reconnect step from the server view's title", async () => {
        endpoints.rows = [endpoint("linear", "expired")]
        await openIn(mcpServerView, {item: mcpItemRef(linear, [linear])!})
        await click(await findByText("Reconnect"))
        await findByText("connect step: linear")
    })
})

describe("MCP server view", () => {
    it("removes by key after the list changed under the view, and asks first", async () => {
        await openIn(mcpServerView, {item: mcpItemRef(linear, [linear])!})
        await findCurrentCrumb("linear")
        // A builder save puts another server in front of it.
        writer.agent = {mcps: [docs, linear]}
        await pickFromMenu(document.querySelector("[aria-haspopup=menu]"), "Remove from agent")
        const dialog = await findByText("", "[role='alertdialog']")
        expect(dialog.textContent).toContain("stays in the project")
        await click(byText("Remove", "[role='alertdialog'] button, [role='alertdialog'] button *"))
        expect(mcps().map((item) => item.name)).toEqual(["docs_search"])
    })

    it("asks a person whose own sign-in lapsed to sign in", async () => {
        // `user_sign_in` with no ready flag: the viewer signed in once and it lapsed.
        endpoints.rows = [
            {
                ...endpoint("linear", "healthy"),
                auth_mode: "oauth",
                secret_id: null,
                user_sign_in: {},
            },
        ]
        const own = withMcpAccountSource(linear, "user")
        writer.agent = {mcps: [own]}
        await openIn(mcpServerView, {item: mcpItemRef(own, [own])!})
        await findByText("Only me")
        expect(document.body.textContent).toContain("Your sign-in")
        expect(byText("Sign in")).toBeTruthy()
    })

    it("says nothing about the project's sign-in on each person's own entry", async () => {
        // "Only me": the project never signed in, and the viewer has not signed in yet.
        endpoints.rows = [
            {
                ...endpoint("linear", "healthy"),
                auth_mode: "oauth",
                secret_id: null,
                user_sign_in: {},
            },
        ]
        const own = withMcpAccountSource(linear, "user")
        writer.agent = {mcps: [own]}
        toolReads.count = 0
        await openIn(mcpServerView, {item: mcpItemRef(own, [own])!})
        await findCurrentCrumb("linear")
        await findByText("Only me")
        expect(byText("Not signed in")).toBeUndefined()
        expect(byText("Reconnect")).toBeUndefined()
        // The project's credential cannot read this server's tools: no list and no error.
        expect(toolReads.count).toBe(0)
        expect(document.body.textContent).not.toContain("did not answer")
    })

    it("lists the tools of each person's own entry with the viewer's own sign-in", async () => {
        // "Only me": the project never signed in, the viewer did.
        endpoints.rows = [
            {
                ...endpoint("linear", "healthy"),
                auth_mode: "oauth",
                secret_id: null,
                user_sign_in: {is_ready: true},
            },
        ]
        const own = withMcpAccountSource(linear, "user")
        writer.agent = {mcps: [own]}
        toolReads.count = 0
        toolReads.accountSources = []
        await openIn(mcpServerView, {item: mcpItemRef(own, [own])!})
        await findByText("List issues")
        expect(toolReads.count).toBe(1)
        expect(toolReads.accountSources).toEqual(["user"])
        expect(byText("Reconnect")).toBeUndefined()
    })

    it("offers no project consent when the viewer's own sign-in is refused", async () => {
        endpoints.rows = [
            {
                ...endpoint("linear", "healthy"),
                auth_mode: "oauth",
                secret_id: null,
                user_sign_in: {is_ready: true},
            },
        ]
        toolReads.failWith = "auth_required"
        const own = withMcpAccountSource(linear, "user")
        writer.agent = {mcps: [own]}
        toolReads.count = 0
        await openIn(mcpServerView, {item: mcpItemRef(own, [own])!})
        await findByText("Expired")
        expect(byText("Sign in")).toBeTruthy()
        expect(byText("Connect")).toBeUndefined()
    })

    it("lists the tools of each person's own entry while the project is signed in", async () => {
        const own = withMcpAccountSource(linear, "user")
        writer.agent = {mcps: [own]}
        toolReads.count = 0
        toolReads.accountSources = []
        await openIn(mcpServerView, {item: mcpItemRef(own, [own])!})
        await findByText("List issues")
        expect(toolReads.count).toBe(1)
        expect(toolReads.accountSources).toEqual(["agent"])
        expect(byText("Reconnect")).toBeUndefined()
    })

    it("says Always ask, and Inherit, for a saved allow whose rules have no floor", async () => {
        const item = {
            ...linear,
            policy: {permission: "allow", tool_permissions: {list_issues: "deny"}},
        }
        writer.agent = {mcps: [item]}
        await openIn(mcpServerView, {item: mcpItemRef(item, [item])!})
        await findByText("Create issue")
        expect(permissionOf("Create issue")?.textContent).toBe("Inherit")
        expect(defaultPermission()?.textContent).toBe("Always ask")
        expect(byText(OTHERS_ASK)).toBeTruthy()
    })

    it("shows the new default with the first rule, and the old one when that rule goes", async () => {
        await openIn(mcpServerView, {item: mcpItemRef(linear, [linear])!})
        await findByText("Create issue")
        expect(defaultPermission()?.textContent).toBe("Follow agent policy")
        expect(permissionOf("Create issue")?.textContent).toBe("Inherit")

        await choose(permissionOf("Create issue"), "Deny")
        expect(defaultPermission()?.textContent).toBe("Always ask")
        expect(byText(OTHERS_ASK)).toBeTruthy()
        expect(permissionOf("List issues")?.textContent).toBe("Inherit")

        await choose(permissionOf("Create issue"), "Inherit")
        expect(defaultPermission()?.textContent).toBe("Follow agent policy")
        expect(byText(OTHERS_ASK)).toBeUndefined()
        expect(mcps()).toEqual([linear])
    })

    it("leaves out a tool the filter hides, and removes the rule it still holds", async () => {
        const item = {
            ...linear,
            policy: {
                tools: {mode: "include", names: ["list_issues"]},
                tool_permissions: {list_issues: "allow", create_issue: "deny"},
            },
        }
        writer.agent = {mcps: [item]}
        await openIn(mcpServerView, {item: mcpItemRef(item, [item])!})
        await findByText("List issues")
        expect(document.querySelector('[aria-label="Permission for Create issue"]')).toBeNull()
        await click(document.querySelector('[aria-label="Remove create_issue"]'))
        expect(mcps()[0]?.policy).toEqual({
            tools: {mode: "include", names: ["list_issues"]},
            tool_permissions: {list_issues: "allow"},
        })
    })

    it("shows the removed state when the server left the agent", async () => {
        writer.agent = {mcps: [docs]}
        await openIn(mcpServerView, {item: mcpItemRef(linear, [linear])!})
        await findByText("This MCP server is no longer in the agent.")
    })
})

describe("a server the project does not have", () => {
    const gone = {
        ...buildMcpAgentItem({slug: "old-server", name: "tavily"}),
        policy: {tools: {mode: "all"}, tool_permissions: {search: "ask"}},
    }
    const missing = (reason = "not_found", ask?: string) => ({
        kind: "mcp_server",
        reference: {slug: "old-server"},
        reason,
        blocks_run: false,
        fix: ask ? {can_edit_agent: false, ask: {role: ask}} : {can_edit_agent: true},
    })
    const openGone = () => openIn(mcpServerView, {item: mcpItemRef(gone, [gone])!})
    const serverSelect = () => document.querySelector('[role="combobox"]')

    beforeEach(() => {
        writer.agent = {mcps: [gone]}
        needs.items = [missing()]
        endpoints.rows = []
    })

    it("says what is missing, and connects a server that the agent then uses", async () => {
        await openGone()
        await findByText("Connect this MCP server")
        expect(byText("Default permission")).toBeUndefined()
        await choose(serverSelect(), "Connect server")
        await findByText("owners: project")
        await click(byText("finish as project"))
        // Only the server changes: the tool prefix and the permissions stay as saved.
        expect(mcps()).toEqual([
            {...gone, connection: {type: "gateway", namespace: "custom", slug: "new-server"}},
        ])
    })

    it("still offers the fix when the needs-setup check has no answer", async () => {
        needs.items = null
        await openGone()
        await findByText("Connect this MCP server")
    })

    it("does not call a server missing when the project's list did not load", async () => {
        needs.items = null
        endpoints.rows = undefined
        await openGone()
        await findCurrentCrumb("old-server")
        await findByText("Default permission")
        expect(byText("Connect this MCP server")).toBeUndefined()
    })

    it("offers the project's servers that the agent does not use yet", () => {
        const rows = [
            endpoint("linear", "healthy"),
            endpoint("docs-search", "healthy"),
            {...endpoint("off", "healthy"), flags: {is_active: false}},
        ]
        const options = mcpReplacementOptions(rows as never, [gone, linear], gone)
        expect(options.map((option) => option.slug)).toEqual(["docs-search"])
    })

    it("tells a viewer who cannot fix it whom to ask, with the select off", async () => {
        writer.readOnly = true
        needs.items = [missing("turned_off", "project_admin")]
        await openGone()
        await findByText("This MCP server is turned off")
        expect(byText("Ask a project admin to set this up.")).toBeTruthy()
        expect(serverSelect()?.hasAttribute("disabled")).toBe(true)
    })
})

describe("MCP server repair view", () => {
    // Saved with an address of its own, before connections; the project has one of that name.
    const legacy = {name: "linear", connection: {type: "http", url: "https://old.example.com"}}
    const connectionSelect = () => document.querySelector('[role="combobox"]')

    it("moves a legacy entry onto the connection of the same name, and keeps its policy", async () => {
        writer.agent = {mcps: [legacy]}
        await openIn(mcpRepairView, {index: 0})
        await findByText("Pick a connection to keep using this server.")
        // The select shows that connection already, so there is nothing to pick.
        expect(connectionSelect()?.textContent).toBe("linear")
        // A builder save writes the policy while the form is open.
        writer.agent = {mcps: [{...legacy, policy: {permission: "ask"}}]}
        await waitFor(() => expect(byText("Save")?.closest("button")?.disabled).toBe(false))
        await click(byText("Save"))
        await waitFor(() =>
            expect(mcps()).toEqual([
                {
                    name: "linear",
                    connection: {type: "gateway", namespace: "custom", slug: "linear"},
                    policy: {permission: "ask"},
                },
            ]),
        )
    })

    it("sets permissions for the picked connection before it is saved", async () => {
        writer.agent = {mcps: [linear]}
        await openIn(mcpRepairView, {item: mcpItemRef(linear, [linear])!})
        const permissions = async () =>
            (await findByText("Set permissions")).closest("button") as HTMLButtonElement
        expect((await permissions()).disabled).toBe(false)
        await choose(connectionSelect(), "docs-search")
        expect((await permissions()).disabled).toBe(false)
        await click(await permissions())
        await findCurrentCrumb("Permissions")
        expect(mcps()).toEqual([linear])
    })

    it("does not call the connection gone while the servers load", async () => {
        endpoints.rows = undefined
        writer.agent = {mcps: [linear]}
        await openIn(mcpRepairView, {item: mcpItemRef(linear, [linear])!})
        await findByText("Tool prefix")
        expect(document.body.textContent).not.toContain("no longer available")
        expect(connectionSelect()).toBeNull()
    })

    const needsSetup = (reason: string) => {
        needs.items = [{kind: "mcp_server", reason, blocks_run: false, reference: {slug: "linear"}}]
        writer.agent = {mcps: [linear]}
        return openIn(mcpRepairView, {item: mcpItemRef(linear, [linear])!})
    }

    it("opens the permissions of a saved connection that has a problem", async () => {
        await needsSetup("turned_off")
        await findByText("Needs setup")
        await click(byText("Set permissions"))
        await findCurrentCrumb("Permissions")
    })

    it("holds the permissions back while the sign-in is expired", async () => {
        await needsSetup("needs_sign_in")
        await findByText("Needs setup")
        expect(byText("Set permissions")?.closest("button")?.disabled).toBe(true)
    })

    it("removes an entry with no key on a phone, by its place", async () => {
        writer.agent = {mcps: [docs, legacy]}
        await openIn(mcpRepairView, {index: 1}, {kind: "phone"})
        await findByText("Pick a connection to keep using this server.")
        await pickFromMenu(document.querySelector("[aria-haspopup=menu]"), "Remove from agent")
        await click(
            await findByText(
                "Remove",
                "[role='alertdialog'] button, [role='alertdialog'] button *",
            ),
        )
        await waitFor(() => expect(mcps()).toEqual([docs]))
        expect(byText("Set permissions")).toBeUndefined()
    })
})

describe("the servers that did not join a run", () => {
    const server = {name: "linear", slug: "linear", needsAuthorization: true, needsOwnSignIn: true}
    const personal = (own: object) => ({
        ...endpoint("linear", "healthy"),
        auth_mode: "oauth",
        secret_id: "secret-1",
        ...own,
    })

    it("offers the person's own sign-in, not a new connection", async () => {
        endpoints.rows = [personal({user_sign_in: null})]
        await openIn(mcpFixView, {servers: [server]})
        expect(await findByText("Sign in", "button")).toBeTruthy()
        expect(byText("Not set up in this project")).toBeUndefined()
        expect(byText("Reconnect", "button")).toBeUndefined()
    })

    it("says the person is signed in once they are", async () => {
        endpoints.rows = [personal({user_sign_in: {is_ready: true}})]
        await openIn(mcpFixView, {servers: [server]})
        expect(await findByText("Signed in")).toBeTruthy()
        expect(byText("Sign in", "button")).toBeUndefined()
    })

    it("offers no project sign-in when the person can have none of their own", async () => {
        endpoints.rows = [personal({})]
        await openIn(mcpFixView, {servers: [server]})
        expect(await findByText("Sign-in needed")).toBeTruthy()
        expect(byText("Reconnect", "button")).toBeUndefined()
    })

    it("keeps Reconnect for a lapsed sign-in of the project", async () => {
        endpoints.rows = [personal({user_sign_in: null})]
        await openIn(mcpFixView, {servers: [{...server, needsOwnSignIn: false}]})
        await click(await findByText("Reconnect", "button"))
        expect(await findByText("connect step: linear")).toBeTruthy()
    })
})

describe("two servers with the same name", () => {
    it("are addressed by slug, so the second one never touches the first", () => {
        const us = {...buildMcpAgentItem({slug: "linear-us", name: "linear"})}
        const eu = {...buildMcpAgentItem({slug: "linear-eu", name: "linear"})}
        const mcps = [us, eu]
        const ref = mcpItemRef(eu, mcps)!
        expect(ref).toEqual({list: "mcps", key: "@slug:linear-eu"})
        expect(removeMcpByRef(mcps, ref)).toEqual([us])
        // The name alone is ambiguous here, so it addresses nothing.
        expect(removeMcpByRef(mcps, {list: "mcps", key: "linear"})).toBe(mcps)
        // A slug address is never read as a name, even when another server is named like it.
        const namedLikeSlug = {...buildMcpAgentItem({slug: "other", name: "x"}), name: "linear-eu"}
        expect(removeMcpByRef([us, eu, namedLikeSlug], ref)).toEqual([us, namedLikeSlug])
    })
})

describe("MCP item keys", () => {
    it("use the entry name, the key the change-set engine uses", () => {
        expect(mcpItemRef(linear, [linear])).toEqual({list: "mcps", key: "linear"})
        expect(mcpItemRef({connection: {slug: "x"}}, [])).toBeNull()
        const list = [linear, docs]
        expect(removeMcpByRef(list, {list: "mcps", key: "nope"})).toBe(list)
    })
})
