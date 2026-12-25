// @vitest-environment jsdom
import {type ReactNode} from "react"

import {sidebarAlwaysOpenGroupsAtomFamily, SESSIONS_SIDEBAR_KEY} from "@agenta/navigation"
import {NavMenu} from "@agenta/navigation-ui"
import {SessionDeleteHost} from "@agenta/sessions-ui"
import {queryClient} from "@agenta/shared/api"
import {projectIdAtom, userAtom} from "@agenta/shared/state"
import AppMessageContext from "@agenta/ui/app-message"
import {QueryClientProvider} from "@tanstack/react-query"
import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {getDefaultStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

const server = vi.hoisted(() => ({
    rows: [] as Record<string, unknown>[],
    writes: [] as unknown[],
    fail: false,
    path: "/w/w1/p/p1/builder/s1",
    query: {chat: ["s1"]} as Record<string, unknown>,
    /** Holds archive open until the test resolves it. */
    archiveGate: null as Promise<void> | null,
}))
vi.mock("next/router", () => {
    const router = {
        basePath: "/m",
        pathname: "/w/[workspace_id]/p/[project_id]/builder/[[...chat]]",
        get asPath() {
            return server.path
        },
        get query() {
            return server.query
        },
        push: async (path: string) => {
            server.path = path
            return true
        },
        prefetch: async () => undefined,
        events: {on: () => undefined, off: () => undefined},
    }
    return {default: router, useRouter: () => router}
})
const installSessionClient = () => {
    const client = {
        querySessions: async () => ({
            sessions: server.rows,
            count: server.rows.length,
            windowing: null,
        }),
        querySessionStreams: async () => ({streams: server.rows, count: server.rows.length}),
        queryInteractions: async () => ({interactions: [], count: 0}),
        setSessionStreamHeader: async (
            body: {session_id: string; body: {name: string}},
            options: unknown,
        ) => {
            server.writes.push({body, options})
            if (server.fail) throw new Error("write failed")
            server.rows = server.rows.map((row) =>
                row.session_id === body.session_id ? {...row, name: body.body.name} : row,
            )
            return {}
        },
        archiveSession: async (body: {session_id: string}) => {
            await server.archiveGate
            if (server.fail) throw new Error("write failed")
            server.rows = server.rows.filter((row) => row.session_id !== body.session_id)
            return {}
        },
        deleteSession: async (body: {session_id: string}) => {
            server.rows = server.rows.filter((row) => row.session_id !== body.session_id)
            return {}
        },
    }
    vi.spyOn(resources, "getSessionsClient").mockReturnValue(client as never)
    vi.spyOn(resources, "getLowPrioritySessionsClient").mockReturnValue(client as never)
}

const {createBuilderSidebarScope} = await import("@/features/builder-page/builderSidebarScope")
const {useSessionHeader} = await import("@/features/chat/useSessionHeader")
const {useMobileNavItems} = await import("@/features/nav/useMobileNavItems")
const {sessionListQueryOptions} = await import("@agenta/entities/session")
const resources = await import("@agenta/sdk/resources")

globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent
window.requestIdleCallback = (callback) =>
    window.setTimeout(() => callback({didTimeout: false, timeRemaining: () => 50}), 0)
window.cancelIdleCallback = window.clearTimeout

Element.prototype.scrollIntoView ??= () => undefined
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

const scope = createBuilderSidebarScope("w1", "p1", () => undefined)
const BuilderRows = () => {
    const sections = scope.useSections()
    return (
        <NavMenu
            items={sections.find((section) => section.key === "chats")!.items}
            collapsed={false}
        />
    )
}
const MainRows = () => {
    const {sessions} = useMobileNavItems("/w/w1/p/p1")
    return <NavMenu items={[sessions]} collapsed={false} />
}
const Title = () => {
    const header = useSessionHeader("p1", "s1")
    return <h1>{header.data?.name}</h1>
}
const mount = (children: ReactNode) =>
    render(
        <QueryClientProvider client={queryClient}>
            {children}
            <AppMessageContext />
            <SessionDeleteHost />
        </QueryClientProvider>,
    )
const menu = async () => {
    const button = await screen.findByRole("button", {name: "Actions for Chat"})
    fireEvent(button, new MouseEvent("pointerdown", {bubbles: true, button: 0}))
    await screen.findByRole("menuitem", {name: "Open"})
}

beforeEach(() => {
    installSessionClient()
    queryClient.clear()
    queryClient.setDefaultOptions({
        ...queryClient.getDefaultOptions(),
        queries: {...queryClient.getDefaultOptions().queries, retry: false},
    })
    const store = getDefaultStore()
    store.set(queryClientAtom, queryClient)
    store.set(projectIdAtom, "p1")
    store.set(sidebarAlwaysOpenGroupsAtomFamily("mobile-main"), [SESSIONS_SIDEBAR_KEY])
    store.set(userAtom, {id: "me"} as never)
    queryClient.setQueryData(["workflows", "builder-agent-revision", "p1"], "builder-rev")
    queryClient.setQueryData(["workflows", "revision", "builder-rev", "p1"], {
        id: "builder-rev",
        workflow_id: "11111111-1111-4111-8111-111111111111",
        data: {parameters: {agent: {llm: {model: "test-model"}}}},
    })
    server.rows = [
        {
            session_id: "s1",
            project_id: "p1",
            name: "Chat",
            owner_user_id: "me",
            updated_at: new Date().toISOString(),
            references: [{key: "workflow", id: "11111111-1111-4111-8111-111111111111"}],
        },
    ]
    server.writes = []
    server.fail = false
    server.archiveGate = null
    server.path = "/w/w1/p/p1/builder/s1"
    server.query = {chat: ["s1"]}
    // Keep the real Builder query and header cache live while the row verbs mutate them.
    queryClient.setQueryData(
        sessionListQueryOptions({
            projectId: "p1",
            agentId: "11111111-1111-4111-8111-111111111111",
            expand: [],
        }).queryKey,
        {pages: [{sessions: server.rows, windowing: null}], pageParams: [null]},
    )
})
afterEach(() => {
    cleanup()
    queryClient.clear()
})

it.each([
    ["Builder", "kebab"],
    ["main", "kebab"],
    ["Builder", "right-click"],
    ["main", "right-click"],
])(
    "shows the shared menu in the %s sidebar through %s and opens the Builder chat",
    async (sidebar, entry) => {
        mount(sidebar === "Builder" ? <BuilderRows /> : <MainRows />)
        if (entry === "right-click") {
            fireEvent.contextMenu(await screen.findByRole("link", {name: "Chat"}))
            await screen.findByRole("menuitem", {name: "Open"})
        } else await menu()
        expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
            "Open",
            "Rename",
            "Pin",
            "Share",
            "Copy share link",
            "Archive",
            "Delete",
        ])
        server.path = "/w/w1/p/p1/apps"
        fireEvent.click(screen.getByRole("menuitem", {name: "Open"}))
        await waitFor(() => expect(server.path).toBe("/w/w1/p/p1/builder/s1"))
    },
)

it("renames the Builder row and the page title without a reload", async () => {
    mount(
        <>
            <BuilderRows />
            <Title />
        </>,
    )
    await menu()
    fireEvent.click(screen.getByRole("menuitem", {name: "Rename"}))
    const input = await screen.findByRole("textbox")
    fireEvent.change(input, {target: {value: "New name"}})
    fireEvent.keyDown(input, {key: "Enter"})
    await screen.findByRole("heading", {name: "New name"})
    expect(screen.getByRole("link", {name: "New name"})).toBeTruthy()
    expect(server.writes).toEqual([
        {
            body: {session_id: "s1", body: {name: "New name"}},
            options: {queryParams: {project_id: "p1", name_source: "manual"}},
        },
    ])
})

it("updates Pin to Unpin in the Builder row menu", async () => {
    mount(<BuilderRows />)
    await menu()
    fireEvent.click(screen.getByRole("menuitem", {name: "Pin"}))
    await menu()
    expect(screen.getByRole("menuitem", {name: "Unpin"})).toBeTruthy()
    fireEvent.click(screen.getByRole("menuitem", {name: "Unpin"}))
    await menu()
    expect(screen.getByRole("menuitem", {name: "Pin"})).toBeTruthy()
})

it("archives the open Builder chat and leaves its page", async () => {
    mount(<BuilderRows />)
    await menu()
    fireEvent.click(screen.getByRole("menuitem", {name: "Archive"}))
    await waitFor(() => expect(server.path).toBe("/w/w1/p/p1/builder"))
    await waitFor(() => expect(screen.queryByRole("link", {name: "Chat"})).toBeNull())
})

it("keeps the page when the user navigates to another chat before archive finishes", async () => {
    let finishArchive = () => undefined as void
    server.archiveGate = new Promise<void>((resolve) => {
        finishArchive = resolve
    })
    mount(<BuilderRows />)
    await menu()
    fireEvent.click(screen.getByRole("menuitem", {name: "Archive"}))
    server.query = {chat: ["s2"]}
    server.path = "/w/w1/p/p1/builder/s2"
    finishArchive()
    await waitFor(() => expect(screen.queryByRole("link", {name: "Chat"})).toBeNull())
    expect(server.path).toBe("/w/w1/p/p1/builder/s2")
})

it("deletes the open Builder chat after confirmation and leaves its page", async () => {
    mount(<BuilderRows />)
    await menu()
    fireEvent.click(screen.getByRole("menuitem", {name: "Delete"}))
    fireEvent.click(await screen.findByRole("button", {name: "Delete"}))
    await waitFor(() => expect(server.path).toBe("/w/w1/p/p1/builder"))
    await waitFor(() => expect(screen.queryByRole("link", {name: "Chat"})).toBeNull())
})

it("keeps the row and page when archive fails", async () => {
    mount(<BuilderRows />)
    await menu()
    server.fail = true
    fireEvent.click(screen.getByRole("menuitem", {name: "Archive"}))
    await screen.findByText("Couldn't archive")
    expect(screen.getByRole("link", {name: "Chat"})).toBeTruthy()
    expect(server.path).toBe("/w/w1/p/p1/builder/s1")
})

it.each(["Builder", "main"])(
    "copies the Builder chat link from the %s sidebar",
    async (sidebar) => {
        let copied = ""
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
                writeText: async (text: string) => {
                    copied = text
                },
            },
        })
        mount(sidebar === "Builder" ? <BuilderRows /> : <MainRows />)
        await menu()
        fireEvent.click(screen.getByRole("menuitem", {name: "Copy share link"}))
        await waitFor(() => expect(copied).toBe(`${window.location.origin}/m/w/w1/p/p1/builder/s1`))
    },
)

it("keeps another owner's Builder chat menu limited to shared actions", async () => {
    getDefaultStore().set(userAtom, {id: "other"} as never)
    mount(<BuilderRows />)
    await menu()
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        "Open",
        "Pin",
        "Copy share link",
    ])
})
