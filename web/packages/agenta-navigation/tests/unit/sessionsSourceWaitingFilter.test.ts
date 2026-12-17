/**
 * "Awaiting input" has no server predicate: the sidebar resolves the gated session ids itself and
 * pushes them down as an explicit id list. The head query did that; the tail query the rail loads
 * on scroll did not, so from the second page on the server answered with every session older than
 * the boundary and the filter leaked. These tests pin the id set onto both requests.
 */
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const querySessions = vi.fn()
const querySessionsFlatPage = vi.fn()
const queryInteractions = vi.fn()

vi.mock("@agenta/entities/session", () => ({
    querySessions: (...args: unknown[]) => querySessions(...args),
    querySessionsFlatPage: (...args: unknown[]) => querySessionsFlatPage(...args),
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
        appWorkflowsListQueryAtom: atom({data: {refs: []}}),
        workflowMolecule: {selectors: {artifactName: () => atom(null)}},
    }
})

vi.mock("@agenta/sessions/row", () => ({
    isAutomationSession: () => false,
    sessionOpenTarget: (row: {session_id: string}) => ({appId: `app-${row.session_id}`}),
}))

vi.mock("@agenta/sessions/state", async () => {
    const {atom} = await import("jotai")
    return {
        pinnedSessionIdsAtom: atom([] as string[]),
        // The source reads through the shared flight, so the stub is its options over `queryInteractions`.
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

// The real filters atom is storage-backed, which does not round-trip under `node`. Swap it for a
// plain writable atom so the test and the source read the same instance.
vi.mock("../../src/dynamic/sessionFilters", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>
    const {atom} = await import("jotai")
    const {atomFamily} = await import("jotai-family")
    const base = atomFamily((_scopeId: string) =>
        atom({
            agentIds: [] as string[],
            status: "all",
            activity: "7d",
            type: "chat",
            groupBy: "date",
        } as any),
    )
    return {
        ...actual,
        sidebarSessionFiltersAtomFamily: atomFamily((scopeId: string) =>
            atom(
                (get) => get(base(scopeId)),
                (get, set, next: Record<string, unknown>) =>
                    set(base(scopeId), {...(get(base(scopeId)) as object), ...next} as any),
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

const PAGE_SIZE = 50

/** `session_ids` is capped at this length by the request model; a longer list is a 422. */
const MAX_SESSION_IDS = 500

const sessionRow = (id: string) => ({
    session_id: id,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: `2026-09-0${(Number(id.slice(1)) % 9) + 1}T00:00:00Z`,
    flags: {is_alive: true, is_running: false},
})

/** The tail walks the cursor, so its stub answers with the page envelope, not a bare list. */
const servePage = (pool: string[]) => async (args: {sessionIds?: string[]; limit: number}) => {
    const ids = args.sessionIds ?? pool
    const sessions = ids.slice(0, args.limit).map(sessionRow)
    return {count: sessions.length, sessions, windowing: {limit: args.limit}}
}

const settle = async (ticks = 12) => {
    for (let index = 0; index < ticks; index++)
        await new Promise((resolve) => setTimeout(resolve, 0))
}

const newStore = () => {
    const store = createStore()
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}})
    store.set(queryClientAtom, queryClient)
    return {store, queryClient}
}

describe("Awaiting input sidebar filter and the paging tail", () => {
    beforeEach(() => {
        querySessions.mockReset()
        querySessionsFlatPage.mockReset()
        queryInteractions.mockReset()
    })

    it("carries the waiting id set on the tail request, not only on the head", async () => {
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const {sidebarSessionPagingAtomFamily, loadMoreSidebarSessionsAtomFamily} =
            await import("../../src/dynamic/sessionsSource")

        // A full head window is what unlocks paging, so the leak needs at least that many gated
        // sessions to be reachable at all.
        const waitingIds = Array.from({length: 60}, (_, index) => `s${index}`)
        queryInteractions.mockResolvedValue(waitingIds.map((id) => ({session_id: id})))
        querySessions.mockImplementation(async (args: {sessionIds?: string[]}) =>
            (args.sessionIds ?? waitingIds).slice(0, PAGE_SIZE).map(sessionRow),
        )
        querySessionsFlatPage.mockImplementation(servePage(waitingIds))

        const {store} = newStore()
        const scope = MAIN_SIDEBAR_SCOPE_ID
        store.set(sidebarSessionFiltersAtomFamily(scope), {status: "waiting"})

        const unsubscribe = store.sub(sidebarSessionPagingAtomFamily(scope), () => {})
        store.get(sidebarSessionPagingAtomFamily(scope))
        await settle()

        const headCalls = querySessions.mock.calls.map(([args]) => args)
        expect(headCalls.length).toBeGreaterThan(0)
        expect(headCalls[0].sessionIds).toEqual([...waitingIds].sort())
        expect(store.get(sidebarSessionPagingAtomFamily(scope)).hasMore).toBe(true)

        store.set(loadMoreSidebarSessionsAtomFamily(scope))
        await settle()

        const tailCalls = querySessionsFlatPage.mock.calls.map(([args]) => args)
        expect(tailCalls.length).toBeGreaterThan(0)
        const tail = tailCalls[tailCalls.length - 1]
        expect(tail.sessionIds).toEqual([...waitingIds].sort())
        expect(tail.newest).toBeTruthy()
        expect(tail.limit).toBe(PAGE_SIZE)

        unsubscribe()
    })

    it("keys on a stable id order, so a reordered poll refetches nothing", async () => {
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const {sidebarSessionPagingAtomFamily, loadMoreSidebarSessionsAtomFamily} =
            await import("../../src/dynamic/sessionsSource")

        const waitingIds = Array.from({length: 60}, (_, index) => `s${index}`)
        const sorted = [...waitingIds].sort()
        // The interactions endpoint applies no ORDER BY, so consecutive polls can answer with the
        // same ids in a different order.
        queryInteractions
            .mockResolvedValueOnce(waitingIds.map((id) => ({session_id: id})))
            .mockResolvedValue([...waitingIds].reverse().map((id) => ({session_id: id})))
        querySessions.mockImplementation(async (args: {sessionIds?: string[]}) =>
            (args.sessionIds ?? sorted).slice(0, PAGE_SIZE).map(sessionRow),
        )
        querySessionsFlatPage.mockImplementation(servePage(sorted))

        const {store, queryClient} = newStore()
        const scope = MAIN_SIDEBAR_SCOPE_ID
        store.set(sidebarSessionFiltersAtomFamily(scope), {status: "waiting"})

        const unsubscribe = store.sub(sidebarSessionPagingAtomFamily(scope), () => {})
        store.get(sidebarSessionPagingAtomFamily(scope))
        await settle()
        store.set(loadMoreSidebarSessionsAtomFamily(scope))
        await settle()

        const requests = () =>
            querySessions.mock.calls.length + querySessionsFlatPage.mock.calls.length
        const before = requests()
        expect(before).toBeGreaterThan(0)

        await queryClient.refetchQueries({queryKey: ["sidebar-sessions-waiting"]})
        await settle()

        expect(queryInteractions.mock.calls.length).toBeGreaterThan(1)
        // The reordered poll must not re-key either session query. Without the sort both the head
        // and the tail refetch, and the tail walks every page again.
        expect(requests()).toBe(before)

        unsubscribe()
    })

    it("truncates the waiting set to the longest id list the server accepts", async () => {
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const {sidebarSessionPagingAtomFamily, loadMoreSidebarSessionsAtomFamily} =
            await import("../../src/dynamic/sessionsSource")

        // More sessions awaiting input than the request model allows in one `session_ids` list.
        const waitingIds = Array.from({length: 620}, (_, index) => `s${index}`)
        const kept = [...waitingIds].sort().slice(0, MAX_SESSION_IDS)
        queryInteractions.mockResolvedValue(waitingIds.map((id) => ({session_id: id})))
        querySessions.mockImplementation(async (args: {sessionIds?: string[]}) =>
            (args.sessionIds ?? []).slice(0, PAGE_SIZE).map(sessionRow),
        )
        querySessionsFlatPage.mockImplementation(servePage(kept))

        const {store} = newStore()
        const scope = MAIN_SIDEBAR_SCOPE_ID
        store.set(sidebarSessionFiltersAtomFamily(scope), {status: "waiting"})

        const unsubscribe = store.sub(sidebarSessionPagingAtomFamily(scope), () => {})
        store.get(sidebarSessionPagingAtomFamily(scope))
        await settle()

        const head = querySessions.mock.calls.map(([args]) => args)[0]
        // Sending all 620 is a 422, which shows the user an empty list rather than a subset.
        expect(head.sessionIds).toHaveLength(MAX_SESSION_IDS)
        expect(head.sessionIds).toEqual(kept)

        store.set(loadMoreSidebarSessionsAtomFamily(scope))
        await settle()

        const tail = querySessionsFlatPage.mock.calls.map(([args]) => args).at(-1)
        expect(tail.sessionIds).toHaveLength(MAX_SESSION_IDS)

        unsubscribe()
    })

    it("leaves the tail request unfiltered by id under any other status", async () => {
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const {sidebarSessionPagingAtomFamily, loadMoreSidebarSessionsAtomFamily} =
            await import("../../src/dynamic/sessionsSource")

        const allIds = Array.from({length: 60}, (_, index) => `s${index}`)
        queryInteractions.mockResolvedValue([])
        querySessions.mockImplementation(async () => allIds.slice(0, PAGE_SIZE).map(sessionRow))
        querySessionsFlatPage.mockImplementation(servePage(allIds))

        const {store} = newStore()
        const scope = MAIN_SIDEBAR_SCOPE_ID
        store.set(sidebarSessionFiltersAtomFamily(scope), {status: "all"})

        const unsubscribe = store.sub(sidebarSessionPagingAtomFamily(scope), () => {})
        store.get(sidebarSessionPagingAtomFamily(scope))
        await settle()

        expect(store.get(sidebarSessionPagingAtomFamily(scope)).hasMore).toBe(true)

        store.set(loadMoreSidebarSessionsAtomFamily(scope))
        await settle()

        const tailCalls = querySessionsFlatPage.mock.calls.map(([args]) => args)
        expect(tailCalls.length).toBeGreaterThan(0)
        expect(tailCalls[tailCalls.length - 1].sessionIds).toBeUndefined()

        unsubscribe()
    })

    it("cannot page at all when fewer than one window of sessions are awaiting input", async () => {
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const {sidebarSessionPagingAtomFamily} = await import("../../src/dynamic/sessionsSource")

        const waitingIds = ["a", "b", "c"]
        queryInteractions.mockResolvedValue(waitingIds.map((id) => ({session_id: id})))
        querySessions.mockImplementation(async (args: {sessionIds?: string[]}) =>
            (args.sessionIds ?? []).map(sessionRow),
        )
        querySessionsFlatPage.mockImplementation(servePage(waitingIds))

        const {store} = newStore()
        const scope = MAIN_SIDEBAR_SCOPE_ID
        store.set(sidebarSessionFiltersAtomFamily(scope), {status: "waiting"})

        const unsubscribe = store.sub(sidebarSessionPagingAtomFamily(scope), () => {})
        store.get(sidebarSessionPagingAtomFamily(scope))
        await settle()

        expect(store.get(sidebarSessionPagingAtomFamily(scope)).hasMore).toBe(false)
        unsubscribe()
    })
})
