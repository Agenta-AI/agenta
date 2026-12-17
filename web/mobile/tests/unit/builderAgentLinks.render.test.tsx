// @vitest-environment jsdom
/**
 * An agent link in the builder page's chat opens the agent beside the chat, in the pane: its tab
 * opens (or comes forward, without a second copy), and a hidden pane shows. Links to anything else,
 * and a click with a modifier key, stay the browser's. The page, its tab state and the chat's real
 * markdown pipeline run; only the heavy pane and chat surfaces around them are stubbed.
 */
import {type ReactNode} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {PROJECT, OTHER_PROJECT, WS, AGENT, OTHER_AGENT} = vi.hoisted(() => ({
    PROJECT: "0190a8b2-0000-7000-8000-00000000aaaa",
    OTHER_PROJECT: "0190a8b2-0000-7000-8000-00000000cccc",
    WS: "0190a8b2-0000-7000-8000-00000000dddd",
    AGENT: "0190a8b2-0000-7000-8000-00000000bbbb",
    OTHER_AGENT: "0190a8b2-0000-7000-8000-00000000eeee",
}))

const page = vi.hoisted(() => ({phone: false, reply: ""}))
const router = vi.hoisted(() => ({replace: vi.fn(async () => true), push: vi.fn()}))

vi.mock("next/router", () => ({
    default: router,
    useRouter: () => ({...router, basePath: "/m", query: {}, asPath: "/"}),
}))
vi.mock("@agenta/chat/hooks", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    // The whole reply at once; the reveal clock is not what this suite is about.
    useTypewriter: (target: string) => ({text: target, settled: true}),
}))
vi.mock("@agenta/entities/drive", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useDriveDirtyGuard: () => undefined,
}))
vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const {atom: jotaiAtom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        builderAgentRevisionIdQueryAtom: jotaiAtom({
            data: "builder-rev",
            isPending: false,
            isFetching: false,
            refetch: () => undefined,
        }),
        agentWorkflowsListQueryStateAtom: jotaiAtom({
            data: [
                {id: AGENT, name: "Support bot", slug: "support-bot"},
                {id: OTHER_AGENT, name: "Billing bot", slug: "billing-bot"},
            ],
        }),
    }
})
vi.mock("@agenta/shared/state", async (importOriginal) => {
    const {atom: jotaiAtom} = await import("jotai")
    return {...(await importOriginal<object>()), userAtom: jotaiAtom({id: "user-1"})}
})
vi.mock("@agenta/ui/hooks", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    // The page asks for the compact window; every other query stays the wide window.
    useWindowMatch: () => page.phone,
}))
vi.mock("@agenta/ui/composed", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    SimpleTooltip: ({children}: {children: ReactNode}) => children,
    usePaneSlide: () => ({animate: false, keepMounted: false}),
    // The pane's size and growth are what "the pane shows" means on each layout.
    SplitPane: ({
        pane,
        fill,
        paneSize,
        paneGrow,
    }: {
        pane: ReactNode
        fill: ReactNode
        paneSize: number
        paneGrow?: boolean
    }) => (
        <div>
            <div data-testid="pane" data-size={paneSize} data-grow={String(Boolean(paneGrow))}>
                {pane}
            </div>
            {fill}
        </div>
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
vi.mock("@/features/chat/useSessionHeader", () => ({useSessionHeader: () => ({data: undefined})}))
vi.mock("@/features/chat/SessionWorkspaceDrawers", () => ({SessionWorkspaceDrawers: () => null}))
vi.mock("@/features/builder/swapToAgent", () => ({
    openAgentInNewTab: vi.fn(),
    swapToAgent: vi.fn(),
}))
vi.mock("@/features/builder-page/BuilderChatTitle", () => ({BuilderChatTitle: () => null}))
vi.mock("@/features/builder-page/BuilderSaveFailed", () => ({BuilderSaveFailed: () => null}))
vi.mock("@/features/builder-page/BuilderPaneHome", () => ({BuilderPaneHome: () => null}))
vi.mock("@/features/builder-page/PaneAddMenu", () => ({PaneAddMenu: () => null}))
vi.mock("@/features/builder-page/PaneSplitMenu", () => ({
    PaneSplitMenu: ({children}: {children: ReactNode}) => children,
    showsPaneSplitMenu: () => false,
}))
vi.mock("@/features/builder-page/BuilderTabStrip", () => ({BuilderTabStrip: () => null}))
vi.mock("@/features/builder-page/BuilderTabContent", () => ({
    BuilderTabContent: ({tab}: {tab: {kind: string; id: string}}) => (
        <div data-testid="tab-content">{`${tab.kind}:${tab.id}`}</div>
    ),
}))
vi.mock("@/features/chat/useChildSessions", () => ({
    useChildSessions: () => ({
        byCallId: new Map(),
        claimNew: () => false,
        onMessagesChanged: () => undefined,
    }),
}))
// The chat column: one finished builder reply, through the real markdown pipeline.
vi.mock("@/features/builder-page/BuilderPageChat", async () => {
    const {AssistantMarkdown} = await import("@/features/chat/AssistantMarkdown")
    return {
        BuilderPageChat: () => <AssistantMarkdown streaming={false} text={page.reply} />,
    }
})

import {
    BUILDER_LAYOUT_KEY,
    DEFAULT_BUILDER_PANE_LAYOUT,
} from "@/features/builder-page/builderLayout"
import {BuilderPage} from "@/features/builder-page/BuilderPage"
import {
    builderTabsAtomFamily,
    builderTabsStorageKey,
    type BuilderTabsState,
} from "@/features/builder-page/builderTabs"
import {AssistantMarkdown} from "@/features/chat/AssistantMarkdown"

import {WithQueryClient} from "../support/queryClient"

const agentUrl = (project: string, agent: string, origin = window.location.origin) =>
    `${origin}/m/w/${WS}/p/${project}/agents/${agent}`

/** Each test its own chat: the tab atoms read storage once per chat id. */
let chat = 0
let store: ReturnType<typeof createStore>

beforeEach(() => {
    chat += 1
    page.phone = false
    page.reply = ""
    router.replace.mockClear()
    window.localStorage.clear()
    store = createStore()
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const chatId = () => `chat-${chat}`
const tabsState = () => store.get(builderTabsAtomFamily(chatId()))

const renderPage = async ({
    reply,
    hidden = false,
    tabs,
}: {
    reply: string
    hidden?: boolean
    tabs?: BuilderTabsState
}) => {
    page.reply = reply
    window.localStorage.setItem(
        BUILDER_LAYOUT_KEY,
        JSON.stringify({...DEFAULT_BUILDER_PANE_LAYOUT, hidden}),
    )
    if (tabs) window.localStorage.setItem(builderTabsStorageKey(chatId()), JSON.stringify(tabs))
    await act(async () => {
        render(
            <WithQueryClient>
                <Provider store={store}>
                    <BuilderPage
                        workspaceId={WS}
                        projectId={PROJECT}
                        routeChatId={chatId()}
                        tab={undefined}
                    />
                </Provider>
            </WithQueryClient>,
        )
    })
}

const link = (name: string) => screen.getByRole("link", {name}) as HTMLAnchorElement
/** Clicks like a browser does; true when the page took the click over. */
const click = async (anchor: Element, init: MouseEventInit = {}) => {
    let taken = false
    await act(async () => {
        taken = !fireEvent.click(anchor, {button: 0, ...init})
    })
    return taken
}
const pane = () => screen.getByTestId("pane")
const shownTab = () => screen.queryByTestId("tab-content")?.textContent ?? null

describe("an agent link in the builder page chat", () => {
    it("opens the agent in the pane, showing a hidden pane", async () => {
        await renderPage({
            reply: `Done. Open [Support bot](${agentUrl(PROJECT, AGENT)}) to try it.`,
            hidden: true,
        })
        expect(pane().dataset.size).toBe("0")
        expect(shownTab()).toBeNull()

        expect(await click(link("Support bot"))).toBe(true)

        expect(tabsState().tabs.map((tab) => `${tab.kind}:${tab.id}`)).toEqual([`agent:${AGENT}`])
        expect(tabsState().active).toBe(`agent:${AGENT}`)
        expect(shownTab()).toBe(`agent:${AGENT}`)
        expect(Number(pane().dataset.size)).toBeGreaterThan(0)
        expect(JSON.parse(window.localStorage.getItem(BUILDER_LAYOUT_KEY) ?? "{}").hidden).toBe(
            false,
        )
    })

    it("brings an open tab forward without a second copy, and clears its dot", async () => {
        await renderPage({
            reply: `See [Support bot](${agentUrl(PROJECT, AGENT)}).`,
            tabs: {
                tabs: [
                    {kind: "agent", id: AGENT, name: "Support bot", dot: true},
                    {kind: "agent", id: OTHER_AGENT, name: "Billing bot"},
                ],
                active: `agent:${OTHER_AGENT}`,
                closed: [],
                followedToolCallIds: [],
            },
        })
        expect(shownTab()).toBe(`agent:${OTHER_AGENT}`)

        expect(await click(link("Support bot"))).toBe(true)

        const state = tabsState()
        expect(state.tabs.map((tab) => tab.id)).toEqual([AGENT, OTHER_AGENT])
        expect(state.active).toBe(`agent:${AGENT}`)
        expect(state.tabs[0].dot).toBe(false)
        expect(shownTab()).toBe(`agent:${AGENT}`)
    })

    it("opens the pane full screen on a phone", async () => {
        page.phone = true
        await renderPage({reply: `See [Support bot](/m/w/${WS}/p/${PROJECT}/agents/${AGENT}).`})
        expect(pane().dataset.grow).toBe("false")

        // The model dropped the origin: the path still opens the agent, not a dead sandbox path.
        expect(await click(link("Support bot"))).toBe(true)

        expect(shownTab()).toBe(`agent:${AGENT}`)
        expect(pane().dataset.grow).toBe("true")
    })

    it("leaves a modified click to the browser", async () => {
        await renderPage({reply: `See [Support bot](${agentUrl(PROJECT, AGENT)}).`, hidden: true})
        for (const init of [{metaKey: true}, {ctrlKey: true}, {shiftKey: true}, {altKey: true}]) {
            expect(await click(link("Support bot"), init), JSON.stringify(init)).toBe(false)
        }
        expect(tabsState().tabs).toEqual([])
        expect(pane().dataset.size).toBe("0")
    })

    it("keeps other links as new-tab links", async () => {
        await renderPage({
            reply: [
                `[Elsewhere](${agentUrl(OTHER_PROJECT, AGENT)})`,
                `[Other site](${agentUrl(PROJECT, AGENT, "https://example.com")})`,
                `[Docs](https://example.com/docs)`,
            ].join(" "),
            hidden: true,
        })
        for (const name of ["Elsewhere", "Other site", "Docs"]) {
            const anchor = link(name)
            expect(anchor.getAttribute("target"), name).toBe("_blank")
            expect(anchor.getAttribute("rel"), name).toBe("noopener noreferrer")
            expect(await click(anchor), name).toBe(false)
        }
        expect(tabsState().tabs).toEqual([])
    })
})

describe("a spelling that harden rewrites to an agent path", () => {
    it("never opens the agent: another host is blocked, a document-relative path stays a path", async () => {
        const path = `/m/w/${WS}/p/${PROJECT}/agents/${AGENT}`
        // The drive resolver, which keeps the path, loads a file reference when it scrolls in.
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        )
        await renderPage({
            reply: `[Elsewhere](//other.example${path}) and [Relative](.${path})`,
            hidden: true,
        })
        expect(screen.queryByRole("link")).toBeNull()
        expect(screen.getByText(/Elsewhere/).textContent).toContain("[blocked]")
        expect(tabsState().tabs).toEqual([])
        expect(pane().dataset.size).toBe("0")
    })
})

describe("an agent link outside the builder page", () => {
    it("stays a new-tab link", async () => {
        await act(async () => {
            render(
                <Provider store={store}>
                    <AssistantMarkdown
                        streaming={false}
                        text={`See [Support bot](${agentUrl(PROJECT, AGENT)}).`}
                    />
                </Provider>,
            )
        })
        const anchor = link("Support bot")
        expect(anchor.getAttribute("target")).toBe("_blank")
        expect(await click(anchor)).toBe(false)
    })
})
