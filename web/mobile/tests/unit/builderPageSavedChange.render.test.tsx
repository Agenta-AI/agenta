// @vitest-environment jsdom
/**
 * "Review" on a saved-change card in the Builder page's chat opens that agent's version history in
 * the pane, over the agent's own tab, also from a hidden pane that held another agent. The page, its
 * tabs, the agent pane and its view stack run; the surfaces around them are stubbed.
 */
import type {ReactNode} from "react"

import {agentAutoCommitStatusAtomFamily} from "@agenta/playground/agent-auto-commit"
import {act, cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

const router = vi.hoisted(() => ({
    replace: vi.fn(async () => true),
    push: vi.fn(async () => true),
    events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()},
}))

const opened = vi.hoisted(() => ({results: [] as boolean[]}))

vi.mock("next/router", () => ({
    default: router,
    useRouter: () => ({...router, basePath: "/m", query: {}, asPath: "/"}),
}))
vi.mock("@agenta/entities/drive", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useDriveDirtyGuard: () => undefined,
}))
vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        builderAgentRevisionIdQueryAtom: atom({data: "builder-rev", isPending: false}),
        agentWorkflowsListQueryStateAtom: atom({
            data: [
                {id: "support", name: "Support bot"},
                {id: "billing", name: "Billing bot"},
            ],
        }),
    }
})
vi.mock("@agenta/entities/sharing", async (importOriginal) => {
    const {atom} = await import("jotai")
    const sharing = atom({isError: false})
    return {...(await importOriginal<object>()), agentSharingQueryAtomFamily: () => sharing}
})
vi.mock("@agenta/shared/state", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {...(await importOriginal<object>()), userAtom: atom({id: "user-1"})}
})
vi.mock("@agenta/playground-ui/agent-version-history", async () => {
    const {defineView} = await import("@agenta/ui/view-stack")
    return {
        agentVersionHistoryView: defineView<{workflowId: string; versionId?: string}>({
            id: "test.history",
            apply: "immediate",
            Component: ({params}) => (
                <p data-testid="history">{`${params.workflowId}:${params.versionId}`}</p>
            ),
        }),
    }
})
vi.mock("@agenta/chat/transcript", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useTranscriptHost: () => ({}),
    AgentChanges: ({actions}: {actions: {onView?: (version: object) => void}}) => (
        <button
            onClick={() =>
                actions.onView?.({workflowId: "support", revisionId: "rev-7", name: "Support bot"})
            }
        >
            Review
        </button>
    ),
}))
vi.mock("@/components/PageTitle", () => ({PageTitle: () => null}))
vi.mock("@/features/nav/AppShell", () => ({
    AppShell: ({children}: {children: ReactNode}) => children,
}))
vi.mock("@/features/nav/NavDrawer", () => ({NavDrawer: () => null}))
vi.mock("@/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermissionState: () => ({pending: false, allowed: true}),
}))
vi.mock("@/features/chat/useSessionHeader", () => ({useSessionHeader: () => ({data: undefined})}))
vi.mock("@/features/chat/SessionWorkspaceDrawers", () => ({SessionWorkspaceDrawers: () => null}))
vi.mock("@/features/chat/useChildSessions", () => ({
    useChildSessions: () => ({
        byCallId: new Map(),
        claimNew: () => false,
        onMessagesChanged: () => undefined,
    }),
}))
vi.mock("@/features/chat/ConfigPane", () => ({ConfigPane: () => null}))
vi.mock("@/features/chat/DrillInBridgeProvider", () => ({
    DrillInBridgeProvider: ({children}: {children: ReactNode}) => children,
}))
vi.mock("@/features/chat/useTriggerTestRun", () => ({useTriggerTestRun: () => undefined}))
vi.mock("@/features/agent-layout/AgentChannelPresence", () => ({default: () => null}))
vi.mock("@/features/agent-pages/useConfigurationRevision", () => ({
    useConfigurationRevision: (agentId: string) => ({
        revisionId: `${agentId}-rev`,
        pin: vi.fn(),
        failed: false,
        retry: vi.fn(),
    }),
}))
vi.mock("@/features/builder/swapToAgent", () => ({
    openAgentInNewTab: vi.fn(),
    swapToAgent: vi.fn(),
}))
vi.mock("@/features/builder-page/usePrivateAgents", () => ({usePrivateAgents: () => new Set()}))
vi.mock("@/features/builder-page/PaneSessions", () => ({
    PaneSessions: () => null,
    usePaneSessionPick: () => ({query: {data: undefined}, session: null}),
}))
vi.mock("@/features/builder-page/AutomationTabContent", async () => {
    const {useEffect} = await import("react")
    return {
        AutomationTabContent: ({onState}: {onState: (state: object) => void}) => {
            // eslint-disable-next-line react-hooks/exhaustive-deps
            useEffect(() => onState({name: "", loading: true}), [])
            return null
        },
    }
})
vi.mock("@/features/builder-page/BuilderChatTitle", () => ({BuilderChatTitle: () => null}))
vi.mock("@/features/builder-page/BuilderPageChat", async () => {
    const {SavedAgentChanges} = await import("@/features/chat/SavedAgentChanges")
    const {defineView, useViewOpener} = await import("@agenta/ui/view-stack")
    const keyView = defineView<object>({
        id: "test.key",
        apply: "immediate",
        Component: () => <p data-testid="key-view">Key</p>,
    })
    const Chat = () => {
        const {open, dialog} = useViewOpener()
        const connect = async () => {
            opened.results.push(await open(keyView, {}, {kind: "project"}))
        }
        return (
            <>
                <SavedAgentChanges parts={[]} finished latest />
                <button onClick={() => void connect()}>Connect</button>
                {dialog}
            </>
        )
    }
    return {BuilderPageChat: Chat}
})

import {PANE_FEATURES} from "@/features/agent-layout/paneFeatures"
import {
    BUILDER_LAYOUT_KEY,
    DEFAULT_BUILDER_PANE_LAYOUT,
    type BuilderPaneLayout,
} from "@/features/builder-page/builderLayout"
import {BuilderPage} from "@/features/builder-page/BuilderPage"
import {
    builderTabKey,
    builderTabsAtomFamily,
    builderTabsStorageKey,
    type BuilderTab,
} from "@/features/builder-page/builderTabs"

import {WithQueryClient} from "../support/queryClient"

beforeEach(() => {
    window.localStorage.clear()
    vi.stubGlobal("matchMedia", () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }))
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    PANE_FEATURES.builderPage = {}
})

const BILLING_TAB: BuilderTab = {kind: "agent", id: "billing", name: "Billing bot"}

const openPage = async (layout: Partial<BuilderPaneLayout>, tab = BILLING_TAB) => {
    const store = createStore()
    window.localStorage.setItem(
        BUILDER_LAYOUT_KEY,
        JSON.stringify({...DEFAULT_BUILDER_PANE_LAYOUT, ...layout}),
    )
    window.localStorage.setItem(
        builderTabsStorageKey("chat-1"),
        JSON.stringify({
            tabs: [tab],
            active: builderTabKey(tab),
            closed: [],
            followedToolCallIds: [],
        }),
    )
    await act(async () => {
        render(
            <WithQueryClient>
                <Provider store={store}>
                    <BuilderPage
                        workspaceId="w"
                        projectId="p"
                        routeChatId="chat-1"
                        tab={undefined}
                    />
                </Provider>
            </WithQueryClient>,
        )
    })
    return {store, pane: screen.getByTestId("pane-frame")}
}

it("opens the version history of the changed agent in the pane", async () => {
    const {store, pane} = await openPage({hidden: true})
    expect(pane.dataset.state).toBe("closed")

    await act(async () => void fireEvent.click(screen.getByRole("button", {name: "Review"})))

    await waitFor(() =>
        expect(within(pane).getByTestId("history").textContent).toBe("support:rev-7"),
    )
    expect(pane.dataset.state).toBe("open")
    expect(store.get(builderTabsAtomFamily("chat-1")).active).toBe("agent:support")
    expect(screen.queryByRole("dialog")).toBeNull()
})

it("opens a view that the chat asks for in the pane's Settings tab, never in a dialog", async () => {
    opened.results = []
    const {store, pane} = await openPage({hidden: true})

    await act(async () => void fireEvent.click(screen.getByRole("button", {name: "Connect"})))

    await waitFor(() => expect(within(pane).getByTestId("key-view")).toBeTruthy())
    expect(pane.dataset.state).toBe("open")
    expect(store.get(builderTabsAtomFamily("chat-1")).active).toMatch(/^settings/)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(opened.results).toEqual([true])
})

it.each([true, false])("features %s: the full page and following the builder", async (on) => {
    PANE_FEATURES.builderPage = {fullScreen: on, followBuilder: on}
    const {pane} = await openPage({hidden: false, fullScreen: true})
    // A stored full page has no way back without its control.
    expect(pane.dataset.mode).toBe(on ? "page" : "docked")
    expect(Boolean(screen.queryByRole("button", {name: "Exit full screen"}))).toBe(on)
    expect(Boolean(screen.queryByRole("button", {name: /follow/i}))).toBe(on)
})

it("a failed save of an agent tab keeps its toast with Retry, also in the background", async () => {
    const {store} = await openPage({hidden: false})
    const status = agentAutoCommitStatusAtomFamily("billing-rev")
    act(() => store.set(status, "error"))
    const failed = () => screen.queryByText("Could not save your changes.")
    await waitFor(() => expect(failed()).toBeTruthy())
    expect(screen.getByRole("button", {name: "Retry"})).toBeTruthy()

    // "Review" shows another agent's tab: the edit of the first one is still not saved.
    await act(async () => void fireEvent.click(screen.getByRole("button", {name: "Review"})))
    await waitFor(() => expect(screen.getByTestId("history")).toBeTruthy())
    expect(failed()).toBeTruthy()

    // Retry runs: the toast stays, and a second press does nothing.
    act(() => store.set(status, "saving"))
    expect(failed()).toBeTruthy()

    act(() => store.set(status, "idle"))
    await waitFor(() => expect(failed()).toBeNull())
})

it("a tab whose automation still loads has a name, and a spinner in place of its icon", async () => {
    await openPage({hidden: false}, {kind: "automation", id: "auto-1", name: ""})
    const tab = screen.getByRole("tab", {name: "Automation"})
    expect(tab.textContent).toBe("Automation")
    expect(tab.querySelector("[data-slot=spinner]")).toBeTruthy()
})
