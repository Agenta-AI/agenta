// @vitest-environment jsdom
/**
 * The pane Sessions tab (B04, B07) and the builder chat "⋯" menu (B03): the latest session shows
 * at once, the picker picks another and "New session" shows a blank one in place; the menu offers
 * the session row's actions, and "Rename" turns the title into an input.
 */
import {act, type ReactNode} from "react"

import {sessionMessagesAtom, setSessionStatusAtom} from "@agenta/chat/state"
import {clearSessionFresh, isSessionFresh} from "@agenta/entities/session"
import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from "@agenta/ui/ui"
import {QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const SEED = [
    {session_id: "s-new", name: "Zahnwerk GmbH", updated_at: "2026-11-20T10:00:00Z"},
    {session_id: "s-old", name: "Dentalis AG", updated_at: "2026-11-19T10:00:00Z"},
]
/** The server's session list; each test starts from SEED. */
const rows = [...SEED]
vi.mock("@agenta/entities/session", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    sessionListQueryOptions: () => ({
        queryKey: ["pane-sessions-test"],
        queryFn: async () => ({sessions: [...rows], total: rows.length}),
    }),
}))
vi.mock("@/features/automations/AutomationRunConversation", () => ({
    AutomationRunConversation: ({sessionId, agentId}: {sessionId: string; agentId: string}) => (
        <div data-testid="conversation" data-agent={agentId}>
            {sessionId}
        </div>
    ),
}))
// The real blank-session start, with ids in order.
const minted = vi.hoisted(() => ({count: 0}))
vi.mock("@/lib/ids", () => ({newId: () => `blank-${++minted.count}`}))
const toasts = vi.hoisted(() => ({show: vi.fn(), dismiss: vi.fn()}))
vi.mock("@agenta/ui/pane", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    usePaneToast: () => toasts,
}))
const menu = vi.hoisted(() => ({clicked: [] as string[], renamed: true}))
vi.mock("@agenta/sessions-ui", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useSessionActions: () => ({
        commitRename: async () => menu.renamed,
        menuItems: () => [
            {key: "rename", label: "Rename"},
            {key: "archive", label: "Archive"},
            {key: "delete", label: "Delete", danger: true},
        ],
        onMenuClick:
            () =>
            ({key}: {key: string}) => {
                menu.clicked.push(key)
            },
    }),
}))
vi.mock("@/features/sessions/SessionRowMenu", () => ({
    SessionRowMenu: ({
        entries,
        onSelect,
        trigger,
    }: {
        entries: {key: string; label: string; disabled?: boolean}[]
        onSelect: (key: string) => (() => void) | void
        trigger: ReactNode
    }) => (
        <div>
            {trigger}
            {entries.map((entry) => (
                <button
                    key={entry.key}
                    data-testid={`menu-${entry.key}`}
                    disabled={entry.disabled}
                    onClick={() => {
                        const run = onSelect(entry.key)
                        if (typeof run === "function") run()
                    }}
                />
            ))}
        </div>
    ),
}))
const router = vi.hoisted(() => ({push: vi.fn()}))
vi.mock("next/router", () => ({
    default: router,
    useRouter: () => ({basePath: "/m", push: router.push}),
}))

import {BuilderChatTitle} from "@/features/builder-page/BuilderChatTitle"
import {PaneSessionList} from "@/features/builder-page/PaneSessionList"
import {PaneSessionMenuRows} from "@/features/builder-page/PaneSessionMenuRows"
import {
    PaneSessions,
    usePaneSessionPick,
    type PaneSessionPick,
} from "@/features/builder-page/PaneSessions"
import {queryClient} from "@/lib/queryClient"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
/** A store that reads the app's query client, as the app's host hydrates it. */
const store = () => {
    const value = createStore()
    value.set(queryClientAtom, queryClient)
    return value
}
let root: Root
let jotaiStore: ReturnType<typeof createStore>

beforeEach(() => {
    menu.clicked = []
    rows.splice(0, rows.length, ...SEED)
    for (let n = 1; n <= minted.count; n++) clearSessionFresh(`blank-${n}`)
    minted.count = 0
    router.push.mockClear()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
})

const render = async (node: ReactNode) => {
    await act(async () => {
        root.render(
            <QueryClientProvider client={queryClient}>
                <Provider store={(jotaiStore = store())}>{node}</Provider>
            </QueryClientProvider>,
        )
    })
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

/** The menu on the open session's name, open. */
const SwitchMenu = ({pick}: {pick: PaneSessionPick}) => (
    <DropdownMenu open modal={false}>
        <DropdownMenuTrigger />
        <DropdownMenuContent>
            <PaneSessionMenuRows pick={pick} />
        </DropdownMenuContent>
    </DropdownMenu>
)

/** As the agent pane shows it: the open session with its menu and "New session", or the list. */
const Pane = () => {
    const pick = usePaneSessionPick("p1", "agent-1")
    if (!pick.session)
        return (
            <PaneSessionList
                pick={pick}
                agentName="Support triage"
                onBack={() => undefined}
                onOpen={pick.pick}
                onNew={pick.startNew}
            />
        )
    return (
        <>
            <SwitchMenu pick={pick} />
            <button onClick={pick.startNew}>New session</button>
            <PaneSessions pick={pick} agentId="agent-1" projectId="p1" workspaceId="w1" />
        </>
    )
}

const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`)
/** The server list loads again, and its update reaches the screen (one more tick). */
const refetchList = () =>
    act(async () => {
        await queryClient.refetchQueries()
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
const newSession = () =>
    [...host.querySelectorAll("button")].find((node) => node.textContent === "New session")!
/** The rows of the open menu. */
const pickerRows = () => [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")]
const pickerRow = (name: string) => pickerRows().find((row) => row.textContent === name)
const checkedRow = () =>
    pickerRows().find((row) => row.getAttribute("aria-checked") === "true")?.textContent

describe("Pane Sessions (B04)", () => {
    it("shows the latest session at once and switches to the one picked", async () => {
        await render(<Pane />)
        expect(byId("conversation")?.textContent).toBe("s-new")
        expect(checkedRow()).toBe("Zahnwerk GmbH")
        await act(async () => pickerRow("Dentalis AG")?.click())
        expect(byId("conversation")?.textContent).toBe("s-old")
        expect(checkedRow()).toBe("Dentalis AG")
    })

    it("shows a blank session of the agent in place on New session", async () => {
        await render(<Pane />)
        await act(async () => newSession().click())
        expect(byId("conversation")?.textContent).toBe("blank-1")
        expect(byId("conversation")?.getAttribute("data-agent")).toBe("agent-1")
        expect(checkedRow()).toBe("Untitled session")
        expect(isSessionFresh("blank-1")).toBe(true)
        expect(router.push).not.toHaveBeenCalled()
    })

    it("shows the unused blank session again on a second tap or after a switch away", async () => {
        await render(<Pane />)
        await act(async () => newSession().click())
        await act(async () => newSession().click())
        await act(async () => pickerRow("Zahnwerk GmbH")?.click())
        await act(async () => newSession().click())
        expect(minted.count).toBe(1)
        expect(byId("conversation")?.textContent).toBe("blank-1")
    })

    it("starts another blank session once the first has a message", async () => {
        await render(<Pane />)
        await act(async () => newSession().click())
        act(() =>
            jotaiStore.set(sessionMessagesAtom, {"blank-1": [{id: "m1", role: "user", parts: []}]}),
        )
        await act(async () => newSession().click())
        expect(minted.count).toBe(2)
        expect(byId("conversation")?.textContent).toBe("blank-2")
    })

    it("starts another blank session once the first ran, also after its cached messages are evicted", async () => {
        await render(<Pane />)
        await act(async () => newSession().click())
        act(() => {
            jotaiStore.set(setSessionStatusAtom, {id: "blank-1", status: "running"})
            jotaiStore.set(setSessionStatusAtom, {id: "blank-1", status: "idle"})
        })
        await act(async () => newSession().click())
        expect(minted.count).toBe(2)
        expect(byId("conversation")?.textContent).toBe("blank-2")
    })

    it("lists the blank session, so a switch away can come back to it", async () => {
        await render(<Pane />)
        await act(async () => newSession().click())
        await act(async () => pickerRow("Zahnwerk GmbH")?.click())
        expect(byId("conversation")?.textContent).toBe("s-new")
        await act(async () => pickerRow("Untitled session")?.click())
        expect(byId("conversation")?.textContent).toBe("blank-1")
    })

    it("drops a blank session once the list has it, so it does not come back", async () => {
        await render(<Pane />)
        await act(async () => newSession().click())
        rows.unshift({
            session_id: "blank-1",
            name: "Weekly check",
            updated_at: "2026-11-21T10:00:00Z",
        })
        await refetchList()
        expect(pickerRow("Weekly check")).toBeDefined()
        rows.shift()
        await refetchList()
        expect(pickerRow("Untitled session")).toBeUndefined()
        expect(pickerRow("Weekly check")).toBeUndefined()
        // The conversation on screen stays.
        expect(byId("conversation")?.textContent).toBe("blank-1")
    })

    it("opens a session row it is given, also one outside the latest sessions", async () => {
        // The latest 50 are full: the test session the card names is not among them.
        rows.splice(
            0,
            rows.length,
            ...Array.from({length: 50}, (_, n) => ({
                session_id: `s-${n}`,
                name: `Session ${n}`,
                updated_at: "2026-11-20T10:00:00Z",
            })),
        )
        const outside = {project_id: "p1", session_id: "s-test", name: "Summary of unread email"}
        const Shown = () => {
            const pick = usePaneSessionPick("p1", "agent-1")
            return (
                <>
                    <button data-testid="show-outside" onClick={() => pick.show(outside)} />
                    <SwitchMenu pick={pick} />
                    <PaneSessions pick={pick} agentId="agent-1" projectId="p1" workspaceId="w1" />
                </>
            )
        }
        await render(<Shown />)
        expect(byId("conversation")?.textContent).toBe("s-0")
        await act(async () => (byId("show-outside") as HTMLButtonElement).click())
        expect(byId("conversation")?.textContent).toBe("s-test")
        // Not among the latest sessions: no row wears the check.
        expect(checkedRow()).toBeUndefined()
        // A later read of the list keeps it.
        await refetchList()
        expect(byId("conversation")?.textContent).toBe("s-test")
    })

    it("offers New session when the agent has no sessions yet", async () => {
        rows.splice(0, rows.length)
        await render(<Pane />)
        expect(pickerRows()).toEqual([])
        expect(host.textContent).toContain("This agent has no sessions yet.")
        await act(async () => newSession().click())
        expect(byId("conversation")?.textContent).toBe("blank-1")
    })
})

describe("Builder chat menu (B03)", () => {
    const chat = {project_id: "p1", session_id: "chat-1", name: "Lead outreach system"}
    const titleOf = (session: typeof chat | undefined) => (
        <BuilderChatTitle
            title="Lead outreach system"
            session={session}
            sessionId="chat-1"
            workspaceId="w1"
            projectId="p1"
            userId="user-1"
        />
    )
    const title = titleOf(chat)

    it("holds the owner's verbs back until it knows whose chat it is", async () => {
        await render(titleOf(undefined))
        const disabled = (key: string) => (byId(`menu-${key}`) as HTMLButtonElement).disabled
        expect(["rename", "archive", "delete"].map(disabled)).toEqual([true, true, true])
    })

    it("shows the new name at once, and offers Retry when the rename fails", async () => {
        menu.renamed = false
        await render(title)
        await act(async () => (byId("menu-rename") as HTMLButtonElement).click())
        const field = host.querySelector("input")!
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
                field,
                "Lead finder",
            )
            field.dispatchEvent(new Event("input", {bubbles: true}))
        })
        await act(async () => field.blur())
        expect(toasts.show).toHaveBeenCalledWith(
            expect.objectContaining({text: "Could not rename this chat.", pinned: true}),
        )
        expect(host.textContent).toContain("Lead outreach system")
        menu.renamed = true
    })

    it("offers the session actions and sends every verb but Rename to them", async () => {
        await render(title)
        expect(
            host.querySelector('button[aria-label="Actions for Lead outreach system"]'),
        ).not.toBe(null)
        await act(async () => (byId("menu-delete") as HTMLButtonElement).click())
        await act(async () => (byId("menu-archive") as HTMLButtonElement).click())
        expect(menu.clicked).toEqual(["delete", "archive"])
    })

    it("turns the title into an input on Rename", async () => {
        await render(title)
        expect(host.querySelector("input")).toBeNull()
        await act(async () => (byId("menu-rename") as HTMLButtonElement).click())
        expect(host.querySelector("input")).not.toBeNull()
        expect(menu.clicked).toEqual([])
    })
})
