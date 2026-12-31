// @vitest-environment jsdom
//
// The session screen on the agent layout: one header, the conversation mounted once, and one
// right panel with one content. The old left pane, the session tab row and the old top bar are
// gone; a hidden agent never mounts its configuration.
import {act} from "react"

import {configPaneRevealRequestAtom} from "@agenta/chat/state"
import {filesDrawerStagedAtomFamily} from "@agenta/entity-ui/drive"
import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const media = vi.hoisted(() => ({width: 1440}))
const files = vi.hoisted(() => ({openPane: vi.fn(), close: vi.fn(), open: false}))
vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width")
        ? media.width <= Number(/([\d.]+)px/.exec(query)?.[1] ?? 0)
        : media.width >= Number(/([\d.]+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
}))
vi.mock("next/router", () => ({
    useRouter: () => ({
        push: vi.fn(),
        query: {},
        asPath: "/",
        events: {on: () => undefined, off: () => undefined, emit: () => undefined},
    }),
}))
// The Configuration content marks itself with the revision it edits.
vi.mock("@/features/agent-layout/LazyConfigurationContent", () => ({
    LazyConfigurationContent: ({revisionId}: {revisionId?: string}) =>
        revisionId ? <div data-testid="configuration" data-revision={revisionId} /> : null,
}))
vi.mock("@/features/builder/LazyBuilderPanel", () => ({LazyBuilderPanel: () => null}))
vi.mock("@/features/nav/AppShell", () => ({
    AppShell: ({children}: {children: React.ReactNode}) => children,
}))
vi.mock("@/features/agent-layout/SessionHeader", () => ({
    SessionHeader: () => <header data-testid="session-header" />,
}))
vi.mock("@/features/chat/useStartBlankSession", () => ({
    useStartBlankSession: () => () => undefined,
}))
vi.mock("@/features/chat/useTriggerTestRun", () => ({useTriggerTestRun: () => undefined}))
vi.mock("@/features/chat/useDriveUrlSync", () => ({
    useDriveUrlSync: () => ({copyLink: () => undefined, onSelectionChange: () => undefined}),
}))
vi.mock("@/features/chat/SessionWorkspaceDrawers", () => ({SessionWorkspaceDrawers: () => null}))
vi.mock("@agenta/entity-ui/drive", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entity-ui/drive")>()),
    DriveSessionProvider: ({children}: {children: React.ReactNode}) => children,
    SessionFilesPane: ({parent}: {parent?: {label: string; onOpen: () => void}}) => (
        <div data-testid="files">
            {parent ? <button onClick={parent.onOpen}>{`Up to ${parent.label}`}</button> : null}
        </div>
    ),
    useSessionFilesPane: () => ({
        open: files.open,
        close: files.close,
        openPane: files.openPane,
        toggle: () => undefined,
    }),
}))
vi.mock("@agenta/sessions-ui", () => ({
    useRequestSessionTabRename: () => () => undefined,
    useSessionActions: () => ({setArchived: () => undefined}),
}))
vi.mock("@agenta/sessions/link", () => ({sessionRoutePath: () => "/"}))
vi.mock("@agenta/sessions/state", async () => {
    const {atom} = await import("jotai")
    const tabs = atom([] as string[])
    return {renderedSessionTabsAtomFamily: () => tabs, sessionTabScope: () => "scope"}
})
vi.mock("@agenta/playground/state", () => ({registerAgentAutoCommitHandler: () => () => undefined}))
vi.mock("@agenta/ui/shortcuts", () => ({useSessionShortcuts: () => undefined}))

import {agentPanelStateAtomFamily, panelStateKey} from "@/features/agent-layout/agentPanelState"
import {SessionWorkspace} from "@/features/chat/SessionWorkspace"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
    localStorage.clear()
    // The stored state is read when its atom is created; each case starts from its own storage.
    agentPanelStateAtomFamily.remove(panelStateKey("anonymous", "proj-1"))
    media.width = 1440
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const openConfiguration = () =>
    localStorage.setItem(
        panelStateKey("anonymous", "proj-1"),
        JSON.stringify({content: "configuration", width: 520, configTab: "agent"}),
    )

const render = async (store: ReturnType<typeof createStore>, agentHidden = false) => {
    await act(async () =>
        root.render(
            <Provider store={store}>
                <SessionWorkspace
                    entityId="rev-1"
                    agentId="agent-1"
                    agentHidden={agentHidden}
                    sessionId="session-1"
                    workspaceId="ws-1"
                    projectId="proj-1"
                    chat={<div data-testid="chat-column" />}
                />
            </Provider>,
        ),
    )
}
const q = (id: string) => host.querySelectorAll(`[data-testid="${id}"]`)
const frame = () => q("pane-frame")[0] as HTMLElement

describe("the session screen on the agent layout", () => {
    it("opens the stored content at the stored width", async () => {
        openConfiguration()
        await render(createStore())
        expect(q("pane-frame")).toHaveLength(1)
        expect(q("configuration")[0]?.getAttribute("data-revision")).toBe("rev-1")
        const panel = frame()
        expect(panel.style.width).toBe("520px")
    })

    it("stays docked under 1100 px, and the conversation stays live", async () => {
        openConfiguration()
        media.width = 1000
        await render(createStore())
        expect(frame().dataset.mode).toBe("docked")
        expect(screen.getByTestId("chat-column").closest("[inert]")).toBeNull()
    })

    it("never mounts the configuration of a hidden agent", async () => {
        openConfiguration()
        await render(createStore(), true)
        expect(q("configuration")).toHaveLength(0)
    })

    it("drops a configuration mounted while the agent was visible when access goes", async () => {
        openConfiguration()
        const store = createStore()
        await render(store)
        expect(q("configuration")).toHaveLength(1)
        await render(store, true)
        expect(q("configuration")).toHaveLength(0)
    })

    it("covers the conversation on a phone", async () => {
        openConfiguration()
        // On a phone the panel opens only when the person opens it (here a reveal request).
        media.width = 390
        const phoneStore = createStore()
        phoneStore.set(configPaneRevealRequestAtom, Date.now())
        await render(phoneStore)
        await act(async () => undefined)
        expect(frame().dataset.mode).toBe("phone")
        expect(frame().dataset.state).toBe("open")
        expect(screen.getByTestId("chat-column").closest("[inert]")).toBeTruthy()
        // Still mounted once, so a running answer goes on.
        expect(q("chat-column")).toHaveLength(1)
    })

    it("on a phone keeps a panel left open on the desktop closed, so the chat shows", async () => {
        openConfiguration()
        media.width = 390
        await render(createStore())
        expect(frame().dataset.state).toBe("closed")
        expect(screen.getByTestId("chat-column").closest("[inert]")).toBeNull()
        expect(q("configuration")).toHaveLength(0)
    })

    it("opens Configuration on a reveal request made before it mounted, and clears it", async () => {
        const store = createStore()
        store.set(configPaneRevealRequestAtom, Date.now())
        await render(store)
        await act(async () => undefined)
        expect(q("configuration")).toHaveLength(1)
        expect(store.get(configPaneRevealRequestAtom)).toBeNull()
    })

    it("Escape in the panel closes it", async () => {
        openConfiguration()
        await render(createStore())
        const panel = frame()
        await act(async () => {
            panel.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))
        })
        expect(panel.dataset.state).toBe("closed")
        expect(
            JSON.parse(localStorage.getItem(panelStateKey("anonymous", "proj-1"))!).content,
        ).toBeNull()
    })

    it("opens Files again after a reload when Files was the stored content", async () => {
        files.openPane.mockClear()
        localStorage.setItem(
            panelStateKey("anonymous", "proj-1"),
            JSON.stringify({content: "files", width: 440, configTab: "agent"}),
        )
        await render(createStore())
        expect(files.openPane).toHaveBeenCalledTimes(1)
    })

    it("restores Files again when the scope moves from the session to the resolved agent", async () => {
        files.openPane.mockClear()
        localStorage.setItem(
            panelStateKey("anonymous", "proj-1"),
            JSON.stringify({content: "files", width: 440, configTab: "agent"}),
        )
        const store = createStore()
        const mount = (agentId?: string) =>
            act(async () =>
                root.render(
                    <Provider store={store}>
                        <SessionWorkspace
                            entityId="rev-1"
                            agentId={agentId}
                            sessionId="session-1"
                            workspaceId="ws-1"
                            projectId="proj-1"
                            chat={<div data-testid="chat-column" />}
                        />
                    </Provider>,
                ),
            )
        await mount(undefined)
        await mount("agent-1")
        // Once for the session scope, once for the agent scope; never read as a close.
        expect(files.openPane).toHaveBeenCalledTimes(2)
        expect(
            JSON.parse(localStorage.getItem(panelStateKey("anonymous", "proj-1"))!).content,
        ).toBe("files")
    })

    it("on a phone closes the panel for a Create with AI prompt, so the session's composer shows", async () => {
        media.width = 390
        const store = createStore()
        store.set(configPaneRevealRequestAtom, Date.now())
        await render(store)
        await act(async () => undefined)
        expect(frame().getAttribute("aria-label")).toBe("Configuration")
        await act(async () => {
            store.set(composerPrefillRequestAtom, {id: 1, text: "Add a skill"})
        })
        expect(
            JSON.parse(localStorage.getItem(panelStateKey("anonymous", "proj-1"))!).content,
        ).toBeNull()
    })

    it("on a phone gives Files the way back to the session, under no second header", async () => {
        files.close.mockClear()
        files.open = true
        media.width = 390
        await render(createStore())
        expect(q("phone-screen-header")).toHaveLength(0)
        await act(async () => screen.getByRole("button", {name: /^Up to /}).click())
        expect(files.close).toHaveBeenCalledTimes(1)
        files.open = false
    })

    it("opens Files at the width Configuration and Builder use, and Full screen fills the page and back", async () => {
        files.open = true
        localStorage.setItem(
            panelStateKey("anonymous", "proj-1"),
            JSON.stringify({content: "files", width: 520, configTab: "agent"}),
        )
        await render(createStore())
        const panel = frame()
        expect(panel.style.width).toBe("520px")
        await act(async () => screen.getByRole("button", {name: "Full screen"}).click())
        expect(panel.getAttribute("data-mode")).toBe("page")
        expect(screen.getByTestId("chat-column").closest("[inert]")).toBeTruthy()
        await act(async () => screen.getByRole("button", {name: "Exit full screen"}).click())
        expect(panel.getAttribute("data-mode")).toBe("docked")
        expect(panel.style.width).toBe("520px")
        files.open = false
    })

    it("opens another session at the stored width after a full page", async () => {
        files.open = true
        localStorage.setItem(
            panelStateKey("anonymous", "proj-1"),
            JSON.stringify({content: "files", width: 520, configTab: "agent"}),
        )
        const store = createStore()
        const mount = (sessionId: string) =>
            act(async () =>
                root.render(
                    <Provider store={store}>
                        <SessionWorkspace
                            entityId="rev-1"
                            agentId="agent-1"
                            sessionId={sessionId}
                            workspaceId="ws-1"
                            projectId="proj-1"
                            chat={<div data-testid="chat-column" />}
                        />
                    </Provider>,
                ),
            )
        await mount("session-1")
        await act(async () => screen.getByRole("button", {name: "Full screen"}).click())
        const panel = frame()
        expect(panel.getAttribute("data-mode")).toBe("page")
        await mount("session-2")
        expect(panel.getAttribute("data-mode")).toBe("docked")
        expect(panel.style.width).toBe("520px")
        files.open = false
    })

    it("gives Files no way back on the desktop: the pane has its own close", async () => {
        files.open = true
        await render(createStore())
        expect(q("files")).toHaveLength(1)
        expect(screen.queryByRole("button", {name: /^Up to /})).toBeNull()
        expect(q("phone-screen-header")).toHaveLength(0)
        files.open = false
    })

    it("puts files staged by a drop aside on a swap and gives them back when Files opens", async () => {
        files.close.mockClear()
        files.open = true
        localStorage.setItem(
            panelStateKey("anonymous", "proj-1"),
            JSON.stringify({content: "files", width: 440, configTab: "agent"}),
        )
        const store = createStore()
        const staged = [{file: new File(["x"], "a.txt")}] as never[]
        store.set(filesDrawerStagedAtomFamily("session-1"), staged)
        await render(store)
        await act(async () => {
            store.set(configPaneRevealRequestAtom, Date.now())
        })
        expect(files.close).toHaveBeenCalledTimes(1)
        // The real close clears what Files held; Files then opens again.
        store.set(filesDrawerStagedAtomFamily("session-1"), [])
        files.open = false
        await render(store)
        files.open = true
        await render(store)
        expect(store.get(filesDrawerStagedAtomFamily("session-1"))).toEqual(staged)
        files.open = false
    })

    it("never gives one session's set-aside files to another session", async () => {
        files.open = true
        localStorage.setItem(
            panelStateKey("anonymous", "proj-1"),
            JSON.stringify({content: "files", width: 440, configTab: "agent"}),
        )
        const store = createStore()
        store.set(filesDrawerStagedAtomFamily("session-1"), [{name: "a"}] as never[])
        const mount = (sessionId: string) =>
            act(async () =>
                root.render(
                    <Provider store={store}>
                        <SessionWorkspace
                            entityId="rev-1"
                            agentId="agent-1"
                            sessionId={sessionId}
                            workspaceId="ws-1"
                            projectId="proj-1"
                            chat={<div data-testid="chat-column" />}
                        />
                    </Provider>,
                ),
            )
        await mount("session-1")
        await act(async () => {
            store.set(configPaneRevealRequestAtom, Date.now())
        })
        store.set(filesDrawerStagedAtomFamily("session-1"), [])
        files.open = false
        await mount("session-2")
        files.open = true
        await mount("session-2")
        expect(store.get(filesDrawerStagedAtomFamily("session-2"))).toEqual([])
        files.open = false
    })
})
