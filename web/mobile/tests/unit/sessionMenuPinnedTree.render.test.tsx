// @vitest-environment jsdom
/**
 * The session menu with child sessions shown: a pinned session's tree follows it into the Pinned
 * group, once, and goes back to the list when the pin goes. With child sessions hidden the menu
 * lists pins alone, as before.
 */
import type {ReactNode} from "react"

import {toggleSessionPinAtom, useSessionCardList} from "@agenta/sessions/state"
import {queryClient as client} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClientProvider} from "@tanstack/react-query"
import {act, renderHook, waitFor} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

import {sessionMenuListArgs} from "@/features/agent-layout/useAgentSessionOrder"

const AGENT = "11111111-1111-4111-8111-111111111111"
const OTHER_AGENT = "22222222-2222-4222-8222-222222222222"

const server = vi.hoisted(() => {
    const row = (id: string, parent: string | null, agent: string) => ({
        session_id: id,
        name: id,
        origin: parent ? "calling_session" : "human",
        calling_session: parent ? {id: parent} : null,
        references: [{id: agent, key: "workflow"}],
        flags: {is_alive: false, is_running: false},
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
    })
    return {
        row,
        db: [] as ReturnType<typeof row>[],
        subtreeReads: 0,
        subtreeFails: false,
        waiting: [] as string[],
        offList: [] as string[],
    }
})

vi.mock("@agenta/entities/session", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@agenta/entities/session")>()
    type Row = (typeof server.db)[number]
    const agentOf = (row: Row) => row.references[0].id
    return {
        ...actual,
        queryInteractions: async () => server.waiting.map((session_id) => ({session_id})),
        // The pins' tree, read by parent.
        querySessionsFlatPage: async (args: {callingSessionIds?: string[]}) => {
            server.subtreeReads += 1
            if (server.subtreeFails) return null
            const sessions = server.db.filter(
                (row) =>
                    row.calling_session && args.callingSessionIds?.includes(row.calling_session.id),
            )
            return {count: sessions.length, sessions, windowing: null}
        },
        // The menu's own lists: the pins by id, and the agent's other sessions.
        sessionListQueryOptions: (filters: {
            agentId?: string | null
            sessionIds?: string[]
            excludeSessionIds?: string[]
            excludeOrigins?: string[]
        }) => ({
            queryKey: ["session-list", JSON.stringify(filters)],
            limit: 50,
            order: "descending",
            queryFn: async () => {
                const sessions = server.db
                    .filter((row) => !filters.agentId || agentOf(row) === filters.agentId)
                    .filter(
                        (row) => !filters.sessionIds || filters.sessionIds.includes(row.session_id),
                    )
                    .filter((row) => !filters.excludeSessionIds?.includes(row.session_id))
                    // Outside the list's window: only a by-id read returns it.
                    .filter((row) => filters.sessionIds || !server.offList.includes(row.session_id))
                    .filter((row) => !filters.excludeOrigins?.includes(row.origin))
                return {sessions, count: sessions.length, windowing: null}
            },
        }),
        nextSessionCursor: () => undefined,
    }
})

const setup = (childSessions: boolean, limit = 50, pins = ["pin"]) => {
    const store = createStore()
    store.set(projectIdAtom, "p1")
    for (const pin of pins) store.set(toggleSessionPinAtom, pin)
    store.set(queryClientAtom, client)
    const wrapper = ({children}: {children: ReactNode}) => (
        <QueryClientProvider client={client}>
            <Provider store={store}>{children}</Provider>
        </QueryClientProvider>
    )
    const hook = renderHook(
        ({children}: {children: boolean}) =>
            useSessionCardList({...sessionMenuListArgs(AGENT, children), limit}),
        {wrapper, initialProps: {children: childSessions}},
    )
    const group = (key: string) =>
        hook.result.current.groups.find((g) => g.key === key)?.rows.map((vm) => vm.id) ?? []
    return {store, hook, group}
}

describe("the session menu's pinned sessions with child sessions shown", () => {
    beforeEach(() => {
        client.clear()
        client.setDefaultOptions({queries: {retry: false, gcTime: 0}})
        localStorage.clear()
        server.subtreeReads = 0
        server.subtreeFails = false
        server.waiting = []
        server.offList = []
        server.db = [
            server.row("pin", null, AGENT),
            server.row("kid", "pin", AGENT),
            server.row("grand", "kid", AGENT),
            // Another agent's session below the pin: not this agent's menu.
            server.row("kid-elsewhere", "pin", OTHER_AGENT),
            server.row("other", null, AGENT),
            server.row("other-kid", "other", AGENT),
        ]
    })

    it("grows no tree under another agent's pin: its child here keeps its place in the list", async () => {
        server.db.push(
            server.row("pin-b", null, OTHER_AGENT),
            server.row("kid-of-b", "pin-b", AGENT),
        )
        const menu = setup(true)
        act(() => menu.store.set(toggleSessionPinAtom, "pin-b"))
        await waitFor(() => expect(menu.group("pinned")).toEqual(["pin", "kid", "grand"]))
        await waitFor(() => expect(menu.group("recent")).toContain("kid-of-b"))
        expect(menu.group("pinned")).not.toContain("kid-of-b")
    })

    it("puts the pin's tree in the Pinned group, once", async () => {
        const menu = setup(true)
        await waitFor(() => expect(menu.group("pinned")).toEqual(["pin", "kid", "grand"]))
        await waitFor(() => expect(menu.group("recent")).toEqual(["other", "other-kid"]))
    })

    it("sends the tree back to the list when the pin goes", async () => {
        const menu = setup(true)
        await waitFor(() => expect(menu.group("pinned")).toEqual(["pin", "kid", "grand"]))
        act(() => menu.store.set(toggleSessionPinAtom, "pin"))
        expect(menu.group("pinned")).toEqual([])
        await waitFor(() =>
            expect([...menu.group("recent")].sort()).toEqual(
                ["grand", "kid", "other", "other-kid", "pin"].sort(),
            ),
        )
    })

    it("cuts recent rows only: a pin's tree shows whole, and Show more reveals the rest", async () => {
        server.db.push(server.row("grand-2", "kid", AGENT))
        const menu = setup(true, 2)
        await waitFor(() =>
            expect([...menu.group("pinned")].sort()).toEqual(["grand", "grand-2", "kid", "pin"]),
        )
        // The limit of 2 leaves one recent row beside the pin; the tree does not count.
        await waitFor(() => expect(menu.group("recent")).toHaveLength(1))
        expect(menu.hook.result.current.canShowMore).toBe(true)
    })

    it("sends a pin's tree back at once when another pin stays", async () => {
        const menu = setup(true, 50, ["pin", "other"])
        await waitFor(() =>
            expect([...menu.group("pinned")].sort()).toEqual(
                ["grand", "kid", "other", "other-kid", "pin"].sort(),
            ),
        )
        act(() => menu.store.set(toggleSessionPinAtom, "pin"))
        // The pinned read still holds "pin" as placeholder data; its tree must not stay.
        expect(menu.group("pinned")).not.toContain("kid")
        expect(menu.group("pinned")).not.toContain("grand")
        // And back in the list at once, from the list's own rows.
        expect(menu.group("recent")).toContain("kid")
    })

    it("keeps a waiting pin's tree under it in Waiting, also rows outside the list's window", async () => {
        server.waiting = ["pin"]
        server.offList = ["kid", "grand"]
        const menu = setup(true)
        await waitFor(() =>
            expect([...menu.group("waiting")].sort()).toEqual(["grand", "kid", "pin"]),
        )
        expect(menu.group("pinned")).toEqual([])
    })

    it("reports a failed read below the pins only while child sessions show", async () => {
        server.subtreeFails = true
        const menu = setup(true)
        await waitFor(() => expect(menu.hook.result.current.treeFailed).toBe(true))
        menu.hook.rerender({children: false})
        expect(menu.hook.result.current.treeFailed).toBe(false)
    })

    it("lists the pins alone with child sessions hidden, and reads no tree", async () => {
        const menu = setup(false)
        await waitFor(() => expect(menu.group("pinned")).toEqual(["pin"]))
        expect(server.subtreeReads).toBe(0)
    })
})
