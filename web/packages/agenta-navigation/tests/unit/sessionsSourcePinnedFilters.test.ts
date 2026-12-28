/**
 * A pin overrides the rail's filters. Hiding sessions that other sessions started, narrowing to
 * one agent, one status, one type or a recent window all narrow the rows under the pins, never
 * the pins. A pinned session is one you asked to keep in reach, so a filter that hid it read as
 * the pin being lost.
 */
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

import type {SidebarSessionFilters} from "../../src/dynamic/sessionFilters"
import type {SessionSidebarRef} from "../../src/dynamic/sessionsSource"

const querySessions = vi.hoisted(() => vi.fn())
const queryInteractions = vi.hoisted(() => vi.fn())

vi.mock("@agenta/entities/session", () => ({
    querySessions: (...args: unknown[]) => querySessions(...args),
    querySessionsFlatPage: vi.fn(async () => ({count: 0, sessions: [], windowing: {}})),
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
        pinnedSessionIdsAtom: atom(() => pins.ids),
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

/** The project's sessions. Every pin fails at least one of the filters the tests turn on. */
const DB: Row[] = [
    {
        // Started by another session: hidden by "Show sub-sessions" off.
        session_id: "pin-child",
        agent: "agent-a",
        origin: "calling_session",
        calling_session: {id: "parent-1"},
        flags: {is_alive: false, is_running: false},
        created_at: OLD,
        updated_at: OLD,
    },
    {
        // A trigger run of another agent, running, recent.
        session_id: "pin-auto",
        agent: "agent-a",
        origin: "trigger",
        flags: {is_alive: true, is_running: true},
        created_at: NOW,
        updated_at: NOW,
    },
    {
        // Archived after it was pinned.
        session_id: "pin-archived",
        agent: "agent-b",
        flags: {is_alive: false, is_running: false},
        archived_at: OLD,
        created_at: OLD,
        updated_at: OLD,
    },
    {
        // Idle on the server, but a gate is open: the "Idle" filter subtracts it.
        session_id: "pin-gated",
        agent: "agent-b",
        flags: {is_alive: false, is_running: false},
        created_at: NOW,
        updated_at: NOW,
    },
    {
        session_id: "plain",
        agent: "agent-b",
        flags: {is_alive: false, is_running: false},
        created_at: NOW,
        updated_at: NOW,
    },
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

const PINS = ["pin-child", "pin-auto", "pin-archived", "pin-gated"]

const settle = async (ticks = 15) => {
    for (let index = 0; index < ticks; index++)
        await new Promise((resolve) => setTimeout(resolve, 0))
}

const pinnedCalls = () =>
    querySessions.mock.calls
        .map(([args]) => args)
        .filter((args) => args.sessionIds?.some((id: string) => id.startsWith("pin-")))

const mountRail = async (filters: Partial<SidebarSessionFilters>) => {
    const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
    const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
    const {sidebarSessionsListAtomFamily} = await import("../../src/dynamic/sessionsSource")
    const store = createStore()
    store.set(
        queryClientAtom,
        new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}}),
    )
    const scope = MAIN_SIDEBAR_SCOPE_ID
    store.set(sidebarSessionFiltersAtomFamily(scope), filters)
    const list = sidebarSessionsListAtomFamily(scope)
    const unsubscribe = store.sub(list, () => undefined)
    store.get(list)
    await settle()
    const shown = () =>
        store
            .get(list)
            .data.filter((ref) => ref.pinned)
            .map((ref) => ref.sessionId)
            .sort()
    return {store, scope, shown, unsubscribe, setFilters: sidebarSessionFiltersAtomFamily}
}

describe("the main sidebar's pins and its filters", () => {
    beforeEach(() => {
        querySessions.mockReset()
        queryInteractions.mockReset()
        querySessions.mockImplementation(serve)
        queryInteractions.mockResolvedValue([{session_id: "pin-gated"}])
        pins.ids = PINS
        memory.clear()
    })

    it("keeps every pin with sub-sessions hidden and every other filter on", async () => {
        const rail = await mountRail({
            childSessions: false,
            type: "chat",
            agentIds: ["agent-b"],
            status: "running",
            activity: "24h",
        })
        expect(rail.shown()).toEqual([...PINS].sort())
        rail.unsubscribe()
    })

    it("reads the pins by id alone, with archived pins included", async () => {
        const rail = await mountRail({
            childSessions: false,
            type: "automation",
            agentIds: ["agent-b"],
            status: "idle",
            activity: "24h",
        })
        const calls = pinnedCalls()
        expect(calls.length).toBeGreaterThan(0)
        for (const call of calls) {
            expect(call.sessionIds).toEqual([...PINS].sort())
            expect(call.includeArchived).toBe(true)
            expect(call.references).toBeUndefined()
            expect(call.flags).toBeUndefined()
            expect(call.origin).toBeUndefined()
            expect(call.excludeOrigins).toBeUndefined()
            expect(call.oldest).toBeUndefined()
        }
        rail.unsubscribe()
    })

    it("keeps a pin that waits for input under Idle", async () => {
        const rail = await mountRail({status: "idle"})
        expect(rail.shown()).toContain("pin-gated")
        rail.unsubscribe()
    })

    it("keeps pins that do not wait for input under Awaiting input", async () => {
        const rail = await mountRail({status: "waiting"})
        expect(rail.shown()).toEqual([...PINS].sort())
        rail.unsubscribe()
    })

    it("keeps a pinned sub-session in the Pinned group with sub-sessions shown", async () => {
        const {store, unsubscribe} = await mountRail({childSessions: true, groupBy: "date"})
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionsListAtomFamily} = await import("../../src/dynamic/sessionsSource")
        const {PINNED_GROUP_KEY} = await import("../../src/dynamic/sessionFilters")
        const child = store
            .get(sidebarSessionsListAtomFamily(MAIN_SIDEBAR_SCOPE_ID))
            .data.find((ref) => ref.sessionId === "pin-child")
        expect(child?.groupKey).toBe(PINNED_GROUP_KEY)
        unsubscribe()
    })

    it("does not re-read the pins when a filter changes", async () => {
        const rail = await mountRail({status: "all"})
        const before = pinnedCalls().length
        expect(before).toBeGreaterThan(0)
        rail.store.set(rail.setFilters(rail.scope), {
            childSessions: false,
            type: "automation",
            agentIds: ["agent-a"],
        })
        await settle()
        expect(pinnedCalls().length).toBe(before)
        rail.unsubscribe()
    })
})

describe("a pinned session the host holds locally", () => {
    it("passes every filter", async () => {
        const {localSessionRefsMatching} = await import("../../src/dynamic/sessionsSource")
        const local: SessionSidebarRef = {
            id: "local-1",
            sessionId: "local-1",
            name: null,
            appId: null,
            agentId: "agent-a",
            pinned: true,
            alive: true,
            running: false,
            isAutomation: false,
            archived: false,
        }
        const filters: SidebarSessionFilters = {
            agentIds: ["agent-b"],
            status: "running",
            activity: "24h",
            type: "automation",
            groupBy: "none",
            childSessions: false,
        }
        expect(localSessionRefsMatching([local], filters, new Set())).toEqual([local])
    })
})
