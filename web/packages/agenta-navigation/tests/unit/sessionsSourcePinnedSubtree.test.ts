/**
 * With child sessions shown, a pinned session's whole tree sits under it in Pinned: children and
 * grandchildren, past every filter and the recency window, each once. Unpinning sends the tree
 * back to its own place, under the filters again. With child sessions hidden, nothing changes.
 */
import {getHostQueryClient} from "@agenta/shared/api"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

import type {SidebarSessionFilters} from "../../src/dynamic/sessionFilters"

const querySessions = vi.hoisted(() => vi.fn())
const queryInteractions = vi.hoisted(() => vi.fn())

vi.mock("@agenta/entities/session", () => ({
    querySessions: (...args: unknown[]) => querySessions(...args),
    // The walk below the pins pages; this server answers in one page.
    querySessionsFlatPage: async (args: unknown) => {
        const sessions = await querySessions(args)
        return sessions && {count: sessions.length, sessions, windowing: null}
    },
    queryInteractions: (...args: unknown[]) => queryInteractions(...args),
    livenessPollInterval: () => false,
    MAX_SESSION_IDS_PER_QUERY: 500,
    SESSION_IDLE_POLL_MS: 60_000,
}))

vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        agentWorkflowsListQueryStateAtom: atom({data: [], isPending: false}),
        builderAgentWorkflowIdAtom: atom(null),
        appWorkflowsListQueryAtom: atom({
            data: {
                refs: [
                    {id: "agent-a", name: "Agent A"},
                    {id: "agent-b", name: "Agent B"},
                ],
            },
        }),
        workflowMolecule: {selectors: {artifactName: () => atom(null)}},
    }
})

vi.mock("@agenta/sessions/row", () => ({
    isAutomationSession: (row: {origin?: string}) => row.origin === "trigger",
    sessionActivityAt: (row: {updated_at?: string | null}) => row.updated_at ?? null,
    sessionOpenTarget: (row: {agent?: string}) => (row.agent ? {appId: row.agent} : null),
}))

const pins = vi.hoisted(() => ({ids: [] as string[]}))
vi.mock("@agenta/sessions/state", async () => {
    const {atom} = await import("jotai")
    return {
        // Writable, so a test can unpin.
        pinnedSessionIdsAtom: atom<string[]>([]),
        actionableInteractionsQueryOptions: (projectId: string) => ({
            queryKey: ["sessions-page", "actionable-interactions", projectId],
            queryFn: () => queryInteractions({projectId, actionableOnly: true}),
            staleTime: 10_000,
        }),
    }
})

vi.mock("@agenta/shared/state", async () => {
    const {atom} = await import("jotai")
    return {idleReadyAtom: atom(true), projectIdAtom: atom("project-1" as string | null)}
})

vi.mock("../../src/dynamic/sessionFilters", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>
    const {atom} = await import("jotai")
    const {atomFamily} = await import("jotai-family")
    const base = atomFamily((_scopeId: string) =>
        atom<SidebarSessionFilters>({
            agentIds: [],
            status: "all",
            activity: "all",
            type: "all",
            groupBy: "none",
            childSessions: true,
        }),
    )
    return {
        ...actual,
        sidebarSessionFiltersAtomFamily: atomFamily((scopeId: string) =>
            atom(
                (get) => get(base(scopeId)),
                (get, set, next: Partial<SidebarSessionFilters>) =>
                    set(base(scopeId), {...get(base(scopeId)), ...next}),
            ),
        ),
    }
})

const memory = new Map<string, string>()
;(globalThis as unknown as {localStorage: unknown}).localStorage = {
    getItem: (key: string) => (memory.has(key) ? memory.get(key)! : null),
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
        return memory.size
    },
}

interface Row {
    session_id: string
    agent: string
    origin?: string
    calling_session?: {id: string}
    flags: {is_alive: boolean; is_running: boolean}
    archived_at?: string | null
    created_at: string
    updated_at: string
}

const OLD = "2020-01-01T00:00:00Z"
const NOW = new Date().toISOString()

const session = (
    id: string,
    parent: string | null,
    {agent = "agent-a", at = NOW, running = false} = {},
): Row => ({
    session_id: id,
    agent,
    ...(parent ? {origin: "calling_session", calling_session: {id: parent}} : {}),
    flags: {is_alive: running, is_running: running},
    created_at: at,
    updated_at: at,
})

const DB: Row[] = [
    session("pin-root", null, {at: OLD}),
    // Old and idle: outside a recent window and the Running status.
    session("child-old", "pin-root", {at: OLD}),
    // Recent: the list returns it too, under its own heading.
    session("child-recent", "pin-root", {running: true}),
    session("grandchild", "child-old", {agent: "agent-b", at: OLD}),
    // An agent the catalog no longer lists: archived agents take their sessions with them.
    session("child-gone", "pin-root", {agent: "agent-gone"}),
    session("plain", null),
    session("plain-child", "plain"),
]

/** The server's own predicates, as the DAO applies them. */
const serve = async (args: {
    sessionIds?: string[]
    references?: {id: string}[]
    flags?: {is_alive?: boolean; is_running?: boolean}
    includeArchived?: boolean
    origin?: string
    excludeOrigins?: string[]
    oldest?: string
    callingSessionIds?: string[]
}) =>
    DB.filter((row) => !args.sessionIds || args.sessionIds.includes(row.session_id))
        .filter(
            (row) =>
                !args.callingSessionIds ||
                args.callingSessionIds.includes(row.calling_session?.id ?? ""),
        )
        .filter((row) => !args.references || args.references.some((ref) => ref.id === row.agent))
        .filter(
            (row) =>
                !args.flags ||
                Object.entries(args.flags).every(
                    ([key, value]) => row.flags[key as keyof Row["flags"]] === value,
                ),
        )
        .filter((row) => args.includeArchived !== false || !row.archived_at)
        .filter((row) => !args.origin || row.origin === args.origin)
        .filter((row) => !args.excludeOrigins?.includes(row.origin ?? ""))
        .filter((row) => !args.oldest || row.updated_at >= args.oldest)
        // Copies, as a server sends: a cached read must not change when the table does.
        .map((row) => structuredClone(row))

const settle = async (ticks = 20) => {
    for (let index = 0; index < ticks; index++)
        await new Promise((resolve) => setTimeout(resolve, 0))
}

const subtreeCalls = () =>
    querySessions.mock.calls.map(([args]) => args).filter((args) => args.callingSessionIds)

const mountRail = async (filters: Partial<SidebarSessionFilters>) => {
    const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
    const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
    const {sidebarSessionsListAtomFamily} = await import("../../src/dynamic/sessionsSource")
    const {pinnedSessionIdsAtom} = await import("@agenta/sessions/state")
    const store = createStore()
    store.set(pinnedSessionIdsAtom as never, pins.ids)
    const client = getHostQueryClient()
    store.set(queryClientAtom, client)
    const scope = MAIN_SIDEBAR_SCOPE_ID
    store.set(sidebarSessionFiltersAtomFamily(scope), filters)
    const list = sidebarSessionsListAtomFamily(scope)
    const unsubscribe = store.sub(list, () => undefined)
    store.get(list)
    await settle()
    const rows = () => store.get(list).data
    const row = (id: string) => rows().find((ref) => ref.sessionId === id)
    const count = (id: string) => rows().filter((ref) => ref.sessionId === id).length
    /** The rows right below `id` in the drawn tree: one level deeper, before the next sibling. */
    const kids = (id: string) => {
        const all = rows()
        const at = all.findIndex((ref) => ref.sessionId === id)
        const depth = all[at]?.tree?.depth ?? 0
        const out: string[] = []
        for (const ref of all.slice(at + 1)) {
            const own = ref.tree?.depth ?? 0
            if (own <= depth) break
            if (own === depth + 1) out.push(ref.sessionId)
        }
        return out.sort()
    }
    const unpinAll = () => store.set(pinnedSessionIdsAtom as never, [])
    const setPins = (ids: string[]) => store.set(pinnedSessionIdsAtom as never, ids)
    return {store, client, scope, rows, row, count, kids, unpinAll, setPins, unsubscribe}
}

/** Every filter on that the subtree has to ignore. */
const NARROW: Partial<SidebarSessionFilters> = {
    childSessions: true,
    groupBy: "date",
    status: "idle",
    activity: "24h",
    type: "chat",
    agentIds: ["agent-b"],
}

describe("a pinned session's tree in the main sidebar", () => {
    beforeEach(() => {
        const client = getHostQueryClient()
        client.clear()
        client.setDefaultOptions({queries: {retry: false, gcTime: 0}})
        querySessions.mockReset()
        queryInteractions.mockReset()
        querySessions.mockImplementation(serve)
        queryInteractions.mockResolvedValue([])
        pins.ids = ["pin-root"]
        memory.clear()
    })

    it("puts children and grandchildren under the pin in Pinned, past every filter", async () => {
        const {PINNED_GROUP_KEY} = await import("../../src/dynamic/sessionFilters")
        const rail = await mountRail(NARROW)
        for (const id of ["child-old", "child-recent", "grandchild"]) {
            expect(rail.row(id)?.groupKey).toBe(PINNED_GROUP_KEY)
            expect(rail.row(id)?.pinned).toBe(false)
        }
        expect(rail.kids("pin-root")).toEqual(["child-old", "child-recent"])
        expect(rail.kids("child-old")).toEqual(["grandchild"])
        expect(rail.row("grandchild")?.tree).toMatchObject({depth: 2, detached: false})
        expect(rail.row("pin-root")?.tree?.descendantCount).toBe(3)
        // A running child keeps its running mark under the pin.
        expect(rail.row("child-recent")?.running).toBe(true)
        rail.unsubscribe()
    })

    it("applies list filters to children when a stored pin no longer exists", async () => {
        querySessions.mockImplementation(async (args) =>
            (await serve(args)).filter((row) => row.session_id !== "pin-root"),
        )
        const rail = await mountRail(NARROW)
        expect(subtreeCalls().length).toBeGreaterThan(0)
        expect(rail.row("pin-root")).toBeUndefined()
        expect(rail.row("child-old")).toBeUndefined()
        expect(rail.row("grandchild")).toBeUndefined()
        rail.unsubscribe()
    })

    it("reads the tree by parent, with none of the filters", async () => {
        const rail = await mountRail(NARROW)
        const calls = subtreeCalls()
        expect(calls.map((args) => args.callingSessionIds)).toEqual([
            ["pin-root"],
            expect.arrayContaining(["child-old", "child-recent", "child-gone"]),
            ["grandchild"],
        ])
        for (const args of calls) {
            expect(args.references).toBeUndefined()
            expect(args.flags).toBeUndefined()
            expect(args.origin).toBeUndefined()
            expect(args.excludeOrigins).toBeUndefined()
            expect(args.oldest).toBeUndefined()
        }
        rail.unsubscribe()
    })

    it("shows each row once, under its pin and not also under its own heading", async () => {
        const rail = await mountRail({childSessions: true, groupBy: "date"})
        // The list window returns child-recent too, under Today.
        expect(rail.count("child-recent")).toBe(1)
        const {PINNED_GROUP_KEY} = await import("../../src/dynamic/sessionFilters")
        expect(rail.row("child-recent")?.groupKey).toBe(PINNED_GROUP_KEY)
        // Before the tree too: the talk pulses compare the running rows, once each.
        const {sidebarSessionRunningIdsAtomFamily} =
            await import("../../src/dynamic/sessionsSource")
        expect(
            rail.store
                .get(sidebarSessionRunningIdsAtomFamily(rail.scope))
                .filter((id) => id === "child-recent"),
        ).toHaveLength(1)
        // A child of a session that is not pinned keeps its own place.
        expect(rail.row("plain-child")?.groupKey).not.toBe(PINNED_GROUP_KEY)
        rail.unsubscribe()
    })

    it("keeps local running status on a child outside the agent filter", async () => {
        const {localSessionRefsAtom} = await import("../../src/dynamic/sessionsSource")
        const rail = await mountRail(NARROW)
        const child = rail.row("child-old")!
        rail.store.set(localSessionRefsAtom, [{...child, underPin: false, running: true}])
        expect(rail.row("child-old")?.running).toBe(true)
        rail.unsubscribe()
    })

    it("keeps a live grandchild under the pin across an archived agent", async () => {
        DB.push(session("live-grandchild", "child-gone"))
        try {
            const rail = await mountRail(NARROW)
            expect(rail.kids("pin-root")).toContain("live-grandchild")
            rail.unsubscribe()
        } finally {
            DB.pop()
        }
    })

    it("still drops the sessions of an archived agent", async () => {
        const rail = await mountRail(NARROW)
        expect(rail.row("child-gone")).toBeUndefined()
        rail.unsubscribe()
    })

    it("shows a pinned child under its pinned parent", async () => {
        pins.ids = ["pin-root", "child-old"]
        const rail = await mountRail(NARROW)
        expect(rail.row("child-old")?.pinned).toBe(true)
        expect(rail.kids("pin-root")).toEqual(["child-old", "child-recent"])
        expect(rail.kids("child-old")).toEqual(["grandchild"])
        expect(rail.count("child-old")).toBe(1)
        rail.unsubscribe()
    })

    it("hides the tree under a collapsed pin like any tree row", async () => {
        const {toggleSidebarSessionTreeAtomFamily} = await import("../../src/dynamic/sessionTree")
        const rail = await mountRail(NARROW)
        rail.store.set(toggleSidebarSessionTreeAtomFamily(rail.scope), "pin-root")
        expect(rail.row("child-old")).toBeUndefined()
        expect(rail.row("pin-root")?.tree?.collapsed).toBe(true)
        rail.store.set(toggleSidebarSessionTreeAtomFamily(rail.scope), "pin-root")
        expect(rail.row("child-old")).toBeDefined()
        rail.unsubscribe()
    })

    it("sends the tree back to its own place, under the filters, once the pin goes", async () => {
        const {PINNED_GROUP_KEY} = await import("../../src/dynamic/sessionFilters")
        const rail = await mountRail({childSessions: true, groupBy: "date", activity: "24h"})
        expect(rail.row("child-old")?.groupKey).toBe(PINNED_GROUP_KEY)
        // Unpinning re-keys the reads; the rows still held for the old pins must not show, not
        // even for a moment.
        rail.unpinAll()
        expect(rail.row("child-old")).toBeUndefined()
        await settle()
        // Old: outside the 24 hour window, so it leaves the rail.
        expect(rail.row("child-old")).toBeUndefined()
        expect(rail.row("grandchild")).toBeUndefined()
        // Recent: back under its own date heading.
        expect(rail.row("child-recent")?.groupKey).not.toBe(PINNED_GROUP_KEY)
        expect(rail.count("child-recent")).toBe(1)
        rail.unsubscribe()
    })

    it("takes the freshest copy of a row: a run the head sees shows under the pin at once", async () => {
        const child = DB.find((row) => row.session_id === "child-recent")!
        child.flags = {is_alive: false, is_running: false}
        try {
            const rail = await mountRail({childSessions: true, groupBy: "date"})
            expect(rail.row("child-recent")?.running).toBe(false)
            child.flags = {is_alive: true, is_running: true}
            // The head polls fast while a row runs; the read below the pins has not polled yet.
            await new Promise((resolve) => setTimeout(resolve, 5))
            await rail.client.refetchQueries({
                predicate: (query) =>
                    query.queryKey[0] === "sidebar-sessions" && query.queryKey[2] !== "older",
            })
            await settle()
            expect(rail.row("child-recent")?.running).toBe(true)
            rail.unsubscribe()
        } finally {
            child.flags = {is_alive: true, is_running: true}
        }
    })

    it("keeps a grandchild under its parent when only that parent is unpinned", async () => {
        pins.ids = ["pin-root", "child-old"]
        const rail = await mountRail(NARROW)
        rail.setPins(["pin-root"])
        // Before any read re-keys and lands.
        expect(rail.kids("pin-root")).toEqual(["child-old", "child-recent"])
        expect(rail.kids("child-old")).toEqual(["grandchild"])
        await settle()
        expect(rail.kids("child-old")).toEqual(["grandchild"])
        rail.unsubscribe()
    })

    it("keeps the rail when the read below the pins fails, and says so under Pinned with Retry", async () => {
        const {sidebarSessionGroupsAtomFamily, sidebarSessionsListAtomFamily} =
            await import("../../src/dynamic/sessionsSource")
        const {PINNED_GROUP_KEY} = await import("../../src/dynamic/sessionFilters")
        let down = true
        querySessions.mockImplementation(async (args: {callingSessionIds?: string[]}) =>
            args.callingSessionIds && down ? null : serve(args),
        )
        const rail = await mountRail({childSessions: true, groupBy: "date"})
        const groups = () => rail.store.get(sidebarSessionGroupsAtomFamily(rail.scope))
        expect(rail.store.get(sidebarSessionsListAtomFamily(rail.scope)).isError).toBe(false)
        // The pin and the list stay; only the rows below the pin are missing.
        expect(rail.row("pin-root")).toBeDefined()
        expect(rail.row("plain")).toBeDefined()
        expect(rail.row("child-old")?.groupKey).not.toBe(PINNED_GROUP_KEY)
        expect(groups().groupError?.groupKey).toBe(PINNED_GROUP_KEY)
        // Retry reads again; once it answers, the tree is back and the error goes.
        down = false
        groups().groupError!.onRetry()
        await settle()
        expect(groups().groupError).toBeUndefined()
        expect(rail.row("child-old")?.groupKey).toBe(PINNED_GROUP_KEY)
        // A failed background refetch keeps the tree it had, with no error on screen.
        down = true
        await rail.client.refetchQueries({queryKey: ["pinned-session-subtree"]}).catch(() => {})
        await settle()
        expect(groups().groupError).toBeUndefined()
        expect(rail.row("child-old")?.groupKey).toBe(PINNED_GROUP_KEY)
        rail.unsubscribe()
    })

    it("keeps a waiting child under its pin under the Idle status", async () => {
        queryInteractions.mockResolvedValue([{session_id: "child-old"}])
        const {PINNED_GROUP_KEY} = await import("../../src/dynamic/sessionFilters")
        const rail = await mountRail({...NARROW, status: "idle"})
        expect(rail.row("child-old")?.groupKey).toBe(PINNED_GROUP_KEY)
        rail.unsubscribe()
    })

    it("takes the tree away when child sessions are turned off", async () => {
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const rail = await mountRail(NARROW)
        expect(rail.row("child-old")).toBeDefined()
        rail.store.set(sidebarSessionFiltersAtomFamily(rail.scope), {childSessions: false})
        await settle()
        expect(rail.rows().map((ref) => ref.sessionId)).toEqual(["pin-root"])
        rail.unsubscribe()
    })

    it("changes nothing with child sessions hidden: pins only, no tree read", async () => {
        const rail = await mountRail({...NARROW, childSessions: false})
        expect(subtreeCalls()).toEqual([])
        expect(rail.rows().map((ref) => ref.sessionId)).toEqual(["pin-root"])
        rail.unsubscribe()
    })
})
