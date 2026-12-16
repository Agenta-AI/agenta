// @vitest-environment jsdom
/**
 * The Builder content of the panel: the 2-day rule over the chats this
 * browser links to the agent, a new chat with quick actions and recent chats, the history, the
 * context chip, the page context of each message as a snapshot, and a switch to another session
 * of the same agent that renders nothing in the builder but the chip.
 */
import {act, useCallback, useContext, useMemo, useState, type ReactNode} from "react"

import {userAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import type {UIMessage} from "ai"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

interface SeenProps {
    entityId: string
    sessionId: string
    beforeSend?: (text: string) => string | undefined
    inputRef?: {current: unknown}
    emptyState?: ReactNode
    composerHeaderExtra?: ReactNode
    belowComposer?: ReactNode
    newChatFooter?: ReactNode
    newChatLayout?: "middle" | "top"
    composerPlaceholder?: string
    composerFeatures?: {slash?: boolean}
    userMessageAccessory?: (message: UIMessage, earlier: UIMessage[]) => ReactNode
}
const seen = vi.hoisted(() => ({
    props: null as null | SeenProps,
    childSessionCards: null as null | {onView: (test: never) => void},
    role: null as string | null,
    renders: 0,
    mounts: 0,
    filled: [] as string[],
}))
vi.mock("@/features/chat/LiveConversation", async () => {
    const {useEffect} = await import("react")
    const {ConversationRoleContext} = await import("@/features/chat/conversationRole")
    const {ChildSessionCardsContext} = await import("@/features/chat/childSessionCards")
    return {
        LiveConversation: (props: SeenProps) => {
            seen.props = props
            seen.childSessionCards = useContext(ChildSessionCardsContext)
            seen.role = useContext(ConversationRoleContext)
            seen.renders += 1
            useEffect(() => {
                seen.mounts += 1
            }, [])
            if (props.inputRef)
                props.inputRef.current = {
                    setMarkdown: async (text: string) => {
                        seen.filled.push(text)
                    },
                    focus: () => undefined,
                }
            return (
                <div data-testid="conversation">
                    {props.emptyState}
                    <div data-testid="composer">{props.composerHeaderExtra}</div>
                    {props.belowComposer}
                    <div data-testid="new-chat-footer" data-layout={props.newChatLayout}>
                        {props.newChatFooter}
                    </div>
                </div>
            )
        },
    }
})
const live = vi.hoisted(() => ({running: [] as string[]}))
const nav = vi.hoisted(() => ({push: vi.fn(async () => true)}))
vi.mock("next/router", () => ({default: {push: nav.push}}))
vi.mock("@/features/sessions/useLivenessPoll", () => ({
    useLivenessPoll: () => ({
        data: live.running.map((id) => ({session_id: id, flags: {is_running: true}})),
        isLoading: false,
    }),
}))
vi.mock("@/features/agent-layout/useAgentRow", () => ({
    useAgentRow: () => ({row: {id: "agent-1", name: "Support triage"}}),
}))
const panel = vi.hoisted(() => ({phone: false, closed: 0}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        builderAgentRevisionIdQueryAtom: atom({
            data: "builder-rev",
            isPending: false,
            isFetching: false,
            refetch: () => undefined,
        }),
        // The builder's test session cards resolve their agent in the agent list.
        agentWorkflowsListQueryStateAtom: atom({data: []}),
        // No workflow names an agent here: the agent list does.
        workflowMolecule: (() => {
            const none = atom(null)
            return {selectors: {artifactName: () => none, artifactSlug: () => none}}
        })(),
    }
})
// The context chip's agent tile reads workflow data this test does not seed; an empty tile is enough.
vi.mock("@agenta/entity-ui/agent", () => ({
    AgentChip: () => <span data-testid="agent-mark" />,
}))
// The chat list: the stored ids it was asked for, answered from `list.rows`.
const list = vi.hoisted(() => ({
    rows: [] as {session_id: string; name?: string; updated_at?: string}[],
    failed: false,
    asked: [] as {sessionIds?: string[]; search?: string; enabled?: boolean}[],
}))
vi.mock("@agenta/sessions/state", () => ({
    useSessionList: (options: {sessionIds?: string[]; search?: string; enabled?: boolean}) => {
        list.asked.push(options)
        const ids = options.sessionIds ?? []
        const rows = list.rows.filter(
            (row) =>
                ids.includes(row.session_id) &&
                (!options.search || row.name?.includes(options.search)),
        )
        return {
            data: options.enabled ? {pages: [list.failed ? null : {sessions: rows}]} : undefined,
            isPending: !options.enabled,
            isError: false,
            refetch: vi.fn(),
            hasNextPage: false,
            isFetchingNextPage: false,
            fetchNextPage: vi.fn(),
        }
    },
    rowsFromPages: (pages: ({sessions: unknown[]} | null)[] | undefined) =>
        (pages ?? []).flatMap((page) => page?.sessions ?? []),
}))
const headers = vi.hoisted(() => ({rows: {} as Record<string, {name?: string}>}))
vi.mock("@/features/chat/useSessionHeader", () => ({
    sessionHeaderKey: (projectId: string, sessionId: string) => [
        "session-stream",
        projectId,
        sessionId,
    ],
    useSessionHeader: (_projectId: string, sessionId: string) => ({
        data: sessionId ? (headers.rows[sessionId] ?? null) : undefined,
        isPending: false,
    }),
}))
vi.mock("next/dynamic", () => ({default: () => () => null}))
vi.mock("next/link", () => ({
    default: ({href, children, ...rest}: {href: string; children: ReactNode}) => (
        <a href={href} {...rest}>
            {children}
        </a>
    ),
}))

import {readBuilderChats, rememberBuilderChat} from "@/features/builder/builderChatLink"
import {BuilderPanel} from "@/features/builder/BuilderPanel"
import {
    pageContextAtom,
    parseContextLine,
    withContextLine,
    type PageContext,
} from "@/features/builder/pageContext"
import {pageSessionIdAtom} from "@/features/chat/pageSessionId"
import {viewFormDirtyAtom} from "@/features/chat/viewFormDirty"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const NOW = Date.now()
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

let root: Root
let container: HTMLDivElement
let store: ReturnType<typeof createStore>
let queryClient: QueryClient

/** Stands in for the agent layout: it renders again on every session switch. */
let switchSession: (sessionId: string) => void = () => undefined
const Layout = ({agentId}: {agentId: string}) => {
    const [, setSessionId] = useState("s1")
    switchSession = (sessionId) => {
        setSessionId(sessionId)
        store.set(pageSessionIdAtom, sessionId)
    }
    const subject = useMemo(() => ({kind: "agent" as const, id: agentId, name: ""}), [agentId])
    const close = useCallback(() => void (panel.closed += 1), [])
    const [full, setFull] = useState(false)
    // Stable like BuilderAskPane's, so a page change does not render the memoized panel.
    const expand = useMemo(() => ({full, onToggle: () => setFull((value) => !value)}), [full])
    return (
        <BuilderPanel
            subject={subject}
            workspaceId="w1"
            projectId="p1"
            onClose={close}
            phone={panel.phone}
            expand={panel.phone ? undefined : expand}
        />
    )
}

const render = async (agentId = "agent-1") => {
    await act(async () => {
        root.render(
            <QueryClientProvider client={queryClient}>
                <Provider store={store}>
                    <Layout agentId={agentId} />
                </Provider>
            </QueryClientProvider>,
        )
    })
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)
const click = async (element: Element | null) => {
    await act(async () => {
        ;(element as HTMLElement).click()
    })
}
const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === text) ?? null

let userCount = 0
beforeEach(() => {
    window.localStorage.clear()
    seen.props = null
    seen.role = null
    seen.renders = 0
    seen.mounts = 0
    seen.filled = []
    list.rows = []
    list.failed = false
    list.asked = []
    live.running = []
    headers.rows = {}
    panel.phone = false
    panel.closed = 0
    store = createStore()
    // A user per test: the panel keeps the last shown chat per user for a remount.
    userCount += 1
    store.set(userAtom, {id: `u${userCount}`} as never)
    queryClient = new QueryClient()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const user = () => `u${userCount}`

describe("BuilderPanel: which chat opens", () => {
    it("runs the builder's revision as the embedded conversation", async () => {
        await render()
        expect(seen.props?.entityId).toBe("builder-rev")
        expect(seen.role).toBe("embedded")
        expect(seen.props?.composerFeatures).toEqual({slash: false})
        expect(seen.props?.composerPlaceholder).toBe("Ask for a change")
    })

    it("opens the newest stored chat when it ran in the last 2 days", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        rememberBuilderChat(user(), "p1", "agent-1", "recent-chat")
        list.rows = [
            {session_id: "recent-chat", name: "Urgency", updated_at: hoursAgo(30)},
            {session_id: "old-chat", name: "Old", updated_at: hoursAgo(200)},
        ]
        await render()
        expect(seen.props?.sessionId).toBe("recent-chat")
        expect(byTestId("builder-chat-title")?.textContent).toBe("Urgency")
        // A chat with messages shows no quick actions.
        expect(byTestId("builder-ready-requests")).toBeNull()
    })

    it("opens a new chat when the newest chat is 3 days old, and lists it under Recent chats", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        list.rows = [
            {session_id: "old-chat", name: "Add the refund skill", updated_at: hoursAgo(72)},
        ]
        await render()
        expect(seen.props?.sessionId).not.toBe("old-chat")
        expect(byTestId("builder-chat-title")?.textContent).toBe("New chat")
        const recent = byTestId("builder-recent-chats")!
        expect(recent.textContent).toContain("Recent chats")
        expect(recent.textContent).toContain("Add the refund skill")
        expect(recent.textContent).toContain("3d")
        expect(recent.textContent).toContain("View all")
        // S07: the intro, composer and quick actions in the middle, Recent chats at the bottom.
        expect(byTestId("new-chat-footer")?.getAttribute("data-layout")).toBe("middle")
        expect(byTestId("new-chat-footer")?.contains(recent)).toBe(true)
    })

    it("opens an old chat that still runs", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "running-chat")
        list.rows = [{session_id: "running-chat", updated_at: hoursAgo(72)}]
        live.running = ["running-chat"]
        await render()
        expect(seen.props?.sessionId).toBe("running-chat")
    })

    it("opens a new chat with no Recent chats part when none is stored, and links it at the first send", async () => {
        await render()
        const sessionId = seen.props!.sessionId
        expect(byTestId("builder-recent-chats")).toBeNull()
        // No stored id: nothing is asked of the server.
        expect(list.asked.every((options) => !options.enabled)).toBe(true)
        expect(readBuilderChats(user(), "p1", "agent-1")).toEqual([])
        act(() => void seen.props!.beforeSend!("Hello"))
        expect(readBuilderChats(user(), "p1", "agent-1")).toEqual([sessionId])
    })

    it("opens a new chat and says the list failed when the query fails", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "chat-1")
        list.rows = [{session_id: "chat-1", updated_at: hoursAgo(1)}]
        list.failed = true
        await render()
        expect(seen.props?.sessionId).not.toBe("chat-1")
        const recent = byTestId("builder-recent-chats")!
        expect(recent.textContent).toContain("The chats could not be loaded.")
        expect(recent.textContent).toContain("Try again")
    })

    it("shows no stored chat the query no longer returns", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "kept")
        rememberBuilderChat(user(), "p1", "agent-1", "gone")
        list.rows = [{session_id: "kept", name: "Kept chat", updated_at: hoursAgo(100)}]
        await render()
        const rows = [...container.querySelectorAll("[data-testid=builder-chat-row]")]
        expect(rows.map((row) => row.textContent)).toEqual(["Kept chat4d"])
    })

    it("asks for the stored ids in one stable order, whatever the link order", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "b")
        rememberBuilderChat(user(), "p1", "agent-1", "a")
        list.rows = [{session_id: "a", updated_at: hoursAgo(1)}]
        await render()
        expect(list.asked.at(-1)?.sessionIds).toEqual(["a", "b"])
    })

    it("never shows the chat of another agent", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "chat-1")
        list.rows = [{session_id: "chat-1", updated_at: hoursAgo(1)}]
        await render("agent-1")
        expect(seen.props?.sessionId).toBe("chat-1")
        await render("agent-2")
        expect(seen.props?.sessionId).not.toBe("chat-1")
    })
})

describe("BuilderPanel: new chat", () => {
    it("shows the question and the line with the agent name", async () => {
        await render()
        expect(container.textContent).toContain("What should we change in Support triage?")
        expect(container.textContent).toContain(
            "I can change it, test it and explain how it works.",
        )
    })

    it("lists four ready requests, and one fills the composer with the agent name without sending", async () => {
        await render()
        const ready = byTestId("builder-ready-requests")!
        const rows = [...ready.querySelectorAll("button")]
        expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual([
            "Suggest improvements",
            "Check for problems",
            "Optimize",
            "Explain how it works",
        ])
        expect(ready.textContent).toContain("I test it and try a cheaper model")
        expect(ready.querySelector("svg")).toBeNull()
        await click(rows[3])
        expect(seen.filled).toEqual([
            "Explain what Support triage does, which tools and automations it uses, and where it can go wrong.",
        ])
        expect(readBuilderChats(user(), "p1", "agent-1")).toEqual([])
    })

    it("opens a recent chat and starts a new one with +", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        list.rows = [
            {session_id: "old-chat", name: "Add the refund skill", updated_at: hoursAgo(100)},
        ]
        await render()
        const firstNew = seen.props!.sessionId
        // The row button holds the title and the age.
        await click(
            [...container.querySelectorAll("[data-testid=builder-chat-row]")].find((row) =>
                row.textContent?.includes("Add the refund skill"),
            ) ?? null,
        )
        expect(seen.props?.sessionId).toBe("old-chat")
        await click(container.querySelector('[aria-label="New chat"]'))
        expect(seen.props?.sessionId).not.toBe("old-chat")
        expect(seen.props?.sessionId).not.toBe(firstNew)
    })

    it("opens the history with View all, and Back returns to the same chat", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        list.rows = [{session_id: "old-chat", name: "Daily summary", updated_at: hoursAgo(100)}]
        await render()
        const sessionId = seen.props!.sessionId
        const mounts = seen.mounts
        await click(button("View all"))
        expect(byTestId("builder-chat-history")?.textContent).toContain("Daily summary")
        expect(container.textContent).toContain("Chat history")
        await click(container.querySelector('[aria-label="Back"]'))
        expect(byTestId("builder-chat-history")).toBeNull()
        // The chat stayed mounted under the history: its composer and scroll are as they were.
        expect(seen.props?.sessionId).toBe(sessionId)
        expect(seen.mounts).toBe(mounts)
    })

    it("expands the pane to the full page and back, keeping the same chat", async () => {
        await render()
        const sessionId = seen.props!.sessionId
        const expand = () => byTestId("builder-expand-full")
        expect(expand()?.getAttribute("aria-label")).toBe("Expand to full page")
        await click(expand())
        expect(expand()?.getAttribute("aria-pressed")).toBe("true")
        expect(expand()?.getAttribute("aria-label")).toBe("Exit full page")
        await click(expand())
        expect(expand()?.getAttribute("aria-pressed")).toBe("false")
        expect(seen.props?.sessionId).toBe(sessionId)
    })
})

describe("BuilderPanel: page context", () => {
    const configuration = {
        kind: "configuration" as const,
        tab: "agent" as const,
        item: {list: "skills" as const, key: "ticket-triage", name: "ticket-triage"},
    }
    const onSession = () => {
        store.set(pageSessionIdAtom, "s1")
        headers.rows.s1 = {name: "Charged twice for March"}
        queryClient.setQueryData(["session-stream", "p1", "s1"], {name: "Charged twice for March"})
    }

    it("shows the session on the chip and sends it, read at send time as a snapshot", async () => {
        onSession()
        await render()
        expect(byTestId("builder-context-chip")?.textContent).toBe(
            "Support triage · Session: Charged twice for March",
        )
        const send = seen.props!.beforeSend!
        let first = ""
        act(() => void (first = send("Make replies shorter")!))
        expect(parseContextLine(first, "Make replies shorter")).toEqual({
            subject: {kind: "agent", id: "agent-1", name: "Support triage"},
            agent: {id: "agent-1", name: "Support triage"},
            page: {kind: "session", session: {id: "s1", name: "Charged twice for March"}},
            has_unsaved_draft: false,
        })
        // On Configuration with an open item and a form with edits.
        act(() => {
            store.set(pageContextAtom, configuration)
            store.set(viewFormDirtyAtom, true)
        })
        expect(byTestId("builder-context-chip")?.textContent).toBe("Support triage · ticket-triage")
        let second = ""
        act(() => void (second = send("Why is it slow?")!))
        // The person navigates away; the queued text keeps what was read at send time.
        act(() => {
            store.set(pageContextAtom, null)
            store.set(viewFormDirtyAtom, false)
        })
        expect(parseContextLine(second, "Why is it slow?")).toEqual({
            subject: {kind: "agent", id: "agent-1", name: "Support triage"},
            agent: {id: "agent-1", name: "Support triage"},
            page: configuration,
            has_unsaved_draft: true,
        })
        expect(parseContextLine(first, "Make replies shorter")?.page?.kind).toBe("session")
    })

    it("removes the chip, sends the agent only, and adds the page back", async () => {
        onSession()
        await render()
        await click(container.querySelector('[aria-label="Remove the context"]'))
        expect(byTestId("builder-context-chip")).toBeNull()
        expect(byTestId("builder-context-add")?.textContent).toBe("Add this page as context")
        let sent = ""
        act(() => void (sent = seen.props!.beforeSend!("Hi")!))
        expect(parseContextLine(sent, "Hi")?.page).toBeUndefined()
        expect(parseContextLine(sent, "Hi")?.agent?.name).toBe("Support triage")
        await click(byTestId("builder-context-add"))
        expect(byTestId("builder-context-chip")?.textContent).toContain("Charged twice for March")
    })

    it("shows the chip again for another agent on the same page part", async () => {
        store.set(pageContextAtom, configuration)
        await render("agent-1")
        await click(container.querySelector('[aria-label="Remove the context"]'))
        expect(byTestId("builder-context-chip")).toBeNull()
        await render("agent-2")
        expect(byTestId("builder-context-chip")?.textContent).toBe("Support triage · ticket-triage")
    })

    it("shows the chip again after a removal on another page", async () => {
        onSession()
        await render()
        await click(container.querySelector('[aria-label="Remove the context"]'))
        headers.rows.s2 = {name: "Login fails on Safari"}
        await act(async () => switchSession("s2"))
        expect(byTestId("builder-context-chip")?.textContent).toBe(
            "Support triage · Session: Login fails on Safari",
        )
    })

    describe("context divider", () => {
        let id = 0
        const message = (context: PageContext | null, words = "Why?"): UIMessage => ({
            id: `m${++id}`,
            role: "user",
            parts: [{type: "text", text: context ? withContextLine(context, words) : words}],
            metadata: {display_content: words},
        })
        const agent = {id: "agent-1", name: "Support triage"}
        const onPage = (page: PageContext["page"], on = agent): PageContext => ({
            agent: on,
            page,
            has_unsaved_draft: false,
        })
        const session = (sessionId: string) => ({
            kind: "session" as const,
            session: {id: sessionId},
        })
        /** Renders each message's divider, given the messages before it. */
        const renderDividers = async (messages: UIMessage[]) => {
            await render()
            const accessory = seen.props!.userMessageAccessory!
            await act(async () => {
                root.render(
                    <QueryClientProvider client={queryClient}>
                        <Provider store={store}>
                            <div data-testid="sent">
                                {messages.map((m, at) => (
                                    <div key={m.id}>{accessory(m, messages.slice(0, at))}</div>
                                ))}
                            </div>
                        </Provider>
                    </QueryClientProvider>,
                )
            })
            return [...container.querySelectorAll("[data-testid=builder-context-divider]")]
        }

        it("shows one on the first message, as a labelled separator", async () => {
            const dividers = await renderDividers([message(onPage(configuration))])
            expect(dividers).toHaveLength(1)
            expect(dividers[0].getAttribute("role")).toBe("separator")
            // An agent is named alone: its page part changes under one divider.
            expect(dividers[0].getAttribute("aria-label")).toContain("Support triage")
            expect(dividers[0].textContent).toBe("Support triage")
        })

        it("shows none for the same agent on another page part, and one for another agent", async () => {
            const dividers = await renderDividers([
                message(onPage(configuration)),
                message(onPage(configuration)),
                message(onPage(session("s1"))),
                message(onPage(configuration, {id: "agent-2", name: "Billing"})),
            ])
            expect(dividers.map((divider) => divider.textContent)).toEqual([
                "Support triage",
                "Billing",
            ])
        })

        it("keys on ids: two agents of one name get one each, a late name none", async () => {
            const dividers = await renderDividers([
                message(onPage(session("s1"), {id: "agent-1", name: ""})),
                message(onPage(session("s1"))),
                message(onPage(session("s1"), {id: "agent-2", name: "Support triage"})),
            ])
            expect(dividers).toHaveLength(2)
        })

        it("keeps the run for the agent only, and marks a message sent with no chip", async () => {
            const dividers = await renderDividers([
                message(onPage(configuration)),
                message({agent, has_unsaved_draft: false}),
                message(null),
                message(onPage(configuration)),
            ])
            expect(dividers).toHaveLength(3)
            expect(dividers[1].textContent).toBe("No agent")
        })

        it("shows one on the first shown message whatever came before it", async () => {
            await render()
            const accessory = seen.props!.userMessageAccessory!
            expect(accessory(message(onPage(configuration)), [])).not.toBeNull()
            const earlier = [message(onPage(configuration))]
            expect(accessory(message(onPage(configuration)), earlier)).toBeNull()
        })
    })
})

describe("BuilderPanel: same-agent switch", () => {
    it("keeps the chat, its ready requests and the conversation; only the chip renders", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        list.rows = [{session_id: "old-chat", name: "Old", updated_at: hoursAgo(100)}]
        store.set(pageSessionIdAtom, "s1")
        headers.rows.s1 = {name: "Charged twice for March"}
        headers.rows.s2 = {name: "Login fails on Safari"}
        await render()
        const sessionId = seen.props!.sessionId
        const renders = seen.renders
        const mounts = seen.mounts

        await act(async () => switchSession("s2"))

        expect(byTestId("builder-context-chip")?.textContent).toBe(
            "Support triage · Session: Login fails on Safari",
        )
        // No render and no remount of the conversation: its composer text, scroll position and
        // running answer are untouched.
        expect(seen.renders).toBe(renders)
        expect(seen.mounts).toBe(mounts)
        expect(seen.props?.sessionId).toBe(sessionId)
        expect(byTestId("builder-ready-requests")).not.toBeNull()
    })

    it("restores the same chat and its ready requests after a remount (a page file change)", async () => {
        await render()
        const sessionId = seen.props!.sessionId
        act(() => root.unmount())
        root = createRoot(container)
        await render()
        expect(seen.props?.sessionId).toBe(sessionId)
        expect(byTestId("builder-ready-requests")?.textContent).toContain("Check for problems")
    })
})

describe("BuilderPanel: on a phone (M04, M06)", () => {
    beforeEach(() => {
        panel.phone = true
    })

    it("has the phone header: back to the session, the title menu and +, no expand and no close", async () => {
        store.set(pageSessionIdAtom, "s1")
        await render()
        const back = container.querySelector('[aria-label="Back to Session"]')
        expect(back?.textContent).toBe("Session")
        expect(byTestId("builder-chat-title")?.textContent).toContain("New chat")
        expect(container.querySelector('[aria-label="New chat"]')).not.toBeNull()
        expect(byTestId("builder-expand-full")).toBeNull()
        expect(container.querySelector('[aria-label="Close the builder"]')).toBeNull()
        await click(back)
        expect(panel.closed).toBe(1)
    })

    it("reads Back when the page has no session", async () => {
        await render()
        expect(container.querySelector('[aria-label="Back"]')).not.toBeNull()
        expect(container.querySelector('[aria-label="Back to Session"]')).toBeNull()
    })

    it("shows 48 px ready requests and recent chats at the list row height (SIZE-02)", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        list.rows = [{session_id: "old-chat", name: "Daily summary", updated_at: hoursAgo(100)}]
        await render()
        const row = byTestId("builder-ready-requests")?.querySelector("button")
        expect(row?.className).toContain("min-h-row-double")
        expect(byTestId("builder-chat-row")?.className).toContain("h-row-single")
        // M04: the intro, composer and quick actions at the top, Recent chats at the bottom.
        expect(byTestId("new-chat-footer")?.getAttribute("data-layout")).toBe("top")
        expect(
            byTestId("new-chat-footer")?.querySelector('[data-testid="builder-recent-chats"]'),
        ).not.toBeNull()
    })

    it("opens the history full screen with a back arrow to the chat, and Back returns to the same chat", async () => {
        rememberBuilderChat(user(), "p1", "agent-1", "old-chat")
        list.rows = [{session_id: "old-chat", name: "Daily summary", updated_at: hoursAgo(100)}]
        await render()
        const sessionId = seen.props!.sessionId
        await click(button("View all"))
        expect(
            [...container.querySelectorAll('[role="heading"], h1')].map((h) => h.textContent),
        ).toContain("Chat history")
        expect(byTestId("builder-chat-row")?.className).toContain("h-row-single")
        await click(container.querySelector('[aria-label="Back to the chat"]'))
        expect(byTestId("builder-chat-history")).toBeNull()
        expect(seen.props?.sessionId).toBe(sessionId)
        // The history's back arrow returns to the chat; it does not close the builder.
        expect(panel.closed).toBe(0)
    })
})

describe("BuilderPanel: test session cards", () => {
    it("opens the test session on the agent's session page, as the page's session", async () => {
        await render()
        nav.push.mockClear()
        act(() =>
            seen.childSessionCards!.onView({
                toolCallId: "call-1",
                agentRef: "email-summary",
                agent: {id: "agent-email", name: "Email Summary"},
                status: "completed",
                session: {project_id: "p1", session_id: "s-test"},
            } as never),
        )
        expect(nav.push).toHaveBeenCalledWith("/w/w1/p/p1/sessions/s-test?agent=agent-email")
    })
})
