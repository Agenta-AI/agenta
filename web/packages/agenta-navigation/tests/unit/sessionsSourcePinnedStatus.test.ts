/**
 * A pinned row shows the same state as any other row: the spinner while a turn runs, the dot
 * while the session is live.
 *
 * The rail reads pins in their own by-id query, and the head window returns the same session
 * too. The head polls at the fast cadence whenever any of its rows runs, while the pinned query
 * only speeds up once one of its OWN rows already reads as running. Dropping the head's copy of a
 * pinned session therefore left the pinned row idle while the session ran, up to a minute, and a
 * short turn never showed at all.
 */
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

import type {SidebarSessionFilters} from "../../src/dynamic/sessionFilters"

const querySessions = vi.hoisted(() => vi.fn())
const queryInteractions = vi.hoisted(() => vi.fn())

vi.mock("@agenta/entities/session", () => ({
    MAX_SESSION_IDS_PER_QUERY: 500,
    SESSION_IDLE_POLL_MS: 60_000,
    querySessions: (...args: unknown[]) => querySessions(...args),
    querySessionsFlatPage: vi.fn(async () => ({count: 0, sessions: [], windowing: {}})),
    queryInteractions: (...args: unknown[]) => queryInteractions(...args),
    livenessPollInterval: () => false,
}))

vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        agentWorkflowsListQueryStateAtom: atom({data: [], isPending: false}),
        builderAgentWorkflowIdAtom: atom(null),
        appWorkflowsListQueryAtom: atom({data: {refs: [{id: "agent-a", name: "Agent A"}]}}),
        workflowMolecule: {selectors: {artifactName: () => atom(null)}},
    }
})

vi.mock("@agenta/sessions/row", () => ({
    isAutomationSession: (row: {origin?: string}) => row.origin === "trigger",
    sessionActivityAt: (row: {updated_at?: string | null}) => row.updated_at ?? null,
    sessionOpenTarget: (row: {agent?: string}) => (row.agent ? {appId: row.agent} : null),
}))

const pinsAtom = vi.hoisted(() => ({current: null as unknown}))
vi.mock("@agenta/sessions/state", async () => {
    const {atom} = await import("jotai")
    const pinned = atom<string[]>([])
    pinsAtom.current = pinned
    return {
        pinnedSessionIdsAtom: pinned,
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
    return {
        ...actual,
        sidebarSessionFiltersAtomFamily: atomFamily((_scopeId: string) =>
            atom<SidebarSessionFilters>({
                agentIds: [],
                status: "all",
                activity: "all",
                type: "all",
                groupBy: "none",
                childSessions: false,
            }),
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
    flags: {is_alive: boolean; is_running: boolean}
    created_at: string
    updated_at: string
}

const NOW = new Date().toISOString()

/** The server's rows, mutable so a test can start or finish a turn between reads. */
let db: Row[] = []

const serve = async (args: {sessionIds?: string[]}) =>
    db
        .filter((row) => !args.sessionIds || args.sessionIds.includes(row.session_id))
        .map((row) => ({...row, flags: {...row.flags}}))

const isPinnedRead = (args: {sessionIds?: string[]}) => Boolean(args.sessionIds?.length)

const settle = async (ticks = 15) => {
    for (let index = 0; index < ticks; index++)
        await new Promise((resolve) => setTimeout(resolve, 0))
}

const setRunning = (sessionId: string, running: boolean) => {
    db = db.map((row) =>
        row.session_id === sessionId
            ? {...row, flags: {is_alive: running, is_running: running}}
            : row,
    )
}

const mountRail = async (pins: string[]) => {
    const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
    const {sidebarSessionsListAtomFamily, sidebarSessionRunningIdsAtomFamily} =
        await import("../../src/dynamic/sessionsSource")
    const store = createStore()
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}})
    store.set(queryClientAtom, queryClient)
    const pinned = pinsAtom.current as Parameters<typeof store.set>[0]
    store.set(pinned as never, pins as never)
    const list = sidebarSessionsListAtomFamily(MAIN_SIDEBAR_SCOPE_ID)
    const unsubscribe = store.sub(list, () => undefined)
    const unsubscribeRunning = store.sub(
        sidebarSessionRunningIdsAtomFamily(MAIN_SIDEBAR_SCOPE_ID),
        () => undefined,
    )
    store.get(list)
    await settle()
    const row = (sessionId: string) =>
        store.get(list).data.find((ref) => ref.sessionId === sessionId)
    return {
        store,
        queryClient,
        row,
        runningIds: () => store.get(sidebarSessionRunningIdsAtomFamily(MAIN_SIDEBAR_SCOPE_ID)),
        setPins: (next: string[]) => store.set(pinned as never, next as never),
        /** The rail's head poll, the one read that runs at the fast cadence. */
        pollHead: async () => {
            await queryClient.refetchQueries({queryKey: ["sidebar-sessions"], exact: false})
            await settle()
        },
        pollPins: async () => {
            await queryClient.refetchQueries({queryKey: ["sidebar-sessions-pinned"]})
            await settle()
        },
        unmount: () => {
            unsubscribe()
            unsubscribeRunning()
        },
    }
}

describe("a pinned row's state in the main sidebar", () => {
    beforeEach(() => {
        querySessions.mockReset()
        queryInteractions.mockReset()
        querySessions.mockImplementation(serve)
        queryInteractions.mockResolvedValue([])
        memory.clear()
        db = [
            {
                session_id: "pinned-1",
                agent: "agent-a",
                flags: {is_alive: false, is_running: false},
                created_at: NOW,
                updated_at: NOW,
            },
            {
                session_id: "recent-1",
                agent: "agent-a",
                flags: {is_alive: false, is_running: false},
                created_at: NOW,
                updated_at: NOW,
            },
        ]
    })

    it("spins as soon as the head poll sees the turn, like an unpinned row", async () => {
        const rail = await mountRail(["pinned-1"])
        expect(rail.row("pinned-1")?.running).toBe(false)

        // Both sessions start a turn; only the head polls before the next check.
        setRunning("pinned-1", true)
        setRunning("recent-1", true)
        await rail.pollHead()

        expect(rail.row("recent-1")?.running).toBe(true)
        expect(rail.row("pinned-1")?.running).toBe(true)
        expect(rail.row("pinned-1")?.alive).toBe(true)
        expect(rail.row("pinned-1")?.pinned).toBe(true)
        // The tree's pulses read the same rows.
        expect(rail.runningIds()).toContain("pinned-1")
        rail.unmount()
    })

    it("stops spinning when the head poll sees the turn end", async () => {
        setRunning("pinned-1", true)
        const rail = await mountRail(["pinned-1"])
        expect(rail.row("pinned-1")?.running).toBe(true)

        setRunning("pinned-1", false)
        await rail.pollHead()

        expect(rail.row("pinned-1")?.running).toBe(false)
        expect(rail.runningIds()).not.toContain("pinned-1")
        rail.unmount()
    })

    it("keeps the pinned read's copy when it is the newer one", async () => {
        const rail = await mountRail(["pinned-1"])
        setRunning("pinned-1", true)
        await rail.pollHead()
        expect(rail.row("pinned-1")?.running).toBe(true)

        // The turn ends and only the pinned read has heard: the older head copy must not win.
        setRunning("pinned-1", false)
        await new Promise((resolve) => setTimeout(resolve, 5))
        await rail.pollPins()

        expect(rail.row("pinned-1")?.running).toBe(false)
        rail.unmount()
    })

    it("keeps a session it just pinned on screen while the pinned read is in flight", async () => {
        const rail = await mountRail([])
        expect(rail.row("recent-1")?.pinned).toBe(false)

        // The pinned read hangs: the row must not vanish from the rail meanwhile.
        querySessions.mockImplementation((args: {sessionIds?: string[]}) =>
            isPinnedRead(args) ? new Promise(() => undefined) : serve(args),
        )
        rail.setPins(["recent-1"])
        await settle()

        expect(rail.row("recent-1")?.pinned).toBe(true)
        rail.unmount()
    })
})

describe("the main sidebar's pinned read", () => {
    beforeEach(() => {
        querySessions.mockReset()
        queryInteractions.mockReset()
        querySessions.mockImplementation(serve)
        queryInteractions.mockResolvedValue([])
        memory.clear()
        db = []
    })

    const pinnedCalls = () =>
        querySessions.mock.calls
            .map(([args]) => args as {sessionIds?: string[]; limit?: number})
            .filter(isPinnedRead)

    it("sends at most 500 ids, in a stable order, so a long pin list never 422s", async () => {
        // Reverse order, so an unsorted slice would keep the wrong 500.
        const pins = Array.from(
            {length: 600},
            (_, index) => `pin-${String(599 - index).padStart(3, "0")}`,
        )
        const rail = await mountRail(pins)
        const calls = pinnedCalls()
        expect(calls.length).toBeGreaterThan(0)
        for (const call of calls) {
            expect(call.sessionIds).toHaveLength(500)
            expect(call.sessionIds).toEqual([...pins].sort().slice(0, 500))
            // By id, unwindowed: the server returns every listed id, not a capped page.
            expect(call.limit).toBeUndefined()
        }
        rail.unmount()
    })

    it("never lets the head's placeholder rows outrank a fresh pinned read", async () => {
        db = [
            {
                session_id: "pinned-1",
                agent: "agent-a",
                flags: {is_alive: true, is_running: true},
                created_at: NOW,
                updated_at: NOW,
            },
        ]
        const rail = await mountRail(["pinned-1"])
        expect(rail.row("pinned-1")?.running).toBe(true)

        // The turn ends; the pinned read hears it.
        setRunning("pinned-1", false)
        await new Promise((resolve) => setTimeout(resolve, 5))
        await rail.pollPins()
        expect(rail.row("pinned-1")?.running).toBe(false)

        // A filter change re-keys the head, which hangs: it shows the previous filter's rows as
        // placeholder, where the pinned session still reads as running.
        querySessions.mockImplementation((args: {sessionIds?: string[]}) =>
            isPinnedRead(args) ? serve(args) : new Promise(() => undefined),
        )
        const {MAIN_SIDEBAR_SCOPE_ID} = await import("../../src/constants")
        const {sidebarSessionFiltersAtomFamily} = await import("../../src/dynamic/sessionFilters")
        const filters = sidebarSessionFiltersAtomFamily(MAIN_SIDEBAR_SCOPE_ID)
        rail.store.set(filters as never, {...rail.store.get(filters), status: "running"} as never)
        await settle()

        expect(rail.row("pinned-1")?.running).toBe(false)
        rail.unmount()
    })
})

/**
 * A completed by-id pinned read is the truth for the ids it asked for. A pin it did not return
 * was deleted (here or on another device), and a cached copy from an older page, which never
 * polls, or from a head read older than the pinned read must not bring it back. Before the read
 * for the current pin set lands, the cached copies are what keep a new pin on screen.
 */
describe("pinnedSessionRows", () => {
    const stream = (sessionId: string, running = false) =>
        ({
            session_id: sessionId,
            flags: {is_alive: running, is_running: running},
            created_at: NOW,
            updated_at: NOW,
        }) as never

    const ids = (rows: {session_id: string}[]) => rows.map((row) => row.session_id).sort()

    it("does not restore a deleted pin from an older page or a stale head", async () => {
        const {pinnedSessionRows} = await import("../../src/dynamic/sessionsSource")
        const pinned = new Set(["kept", "deleted"])
        const rows = pinnedSessionRows({
            pinned,
            queriedPinned: pinned,
            // The by-id read landed at t=200 without the deleted session.
            pinnedRows: [stream("kept")],
            pinnedAt: 200,
            // The head answered BEFORE the pinned read, so its copy is stale.
            headRows: [stream("deleted")],
            headAt: 100,
            olderRows: [stream("deleted")],
        })
        expect(ids(rows)).toEqual(["kept"])
    })

    it("does not restore a deleted pin from an older page when the head is fresher", async () => {
        const {pinnedSessionRows} = await import("../../src/dynamic/sessionsSource")
        const pinned = new Set(["kept", "deleted"])
        const rows = pinnedSessionRows({
            pinned,
            queriedPinned: pinned,
            pinnedRows: [stream("kept")],
            pinnedAt: 200,
            headRows: [],
            headAt: 300,
            olderRows: [stream("deleted")],
        })
        expect(ids(rows)).toEqual(["kept"])
    })

    it("keeps a new pin on screen from the cached copies while its read is in flight", async () => {
        const {pinnedSessionRows} = await import("../../src/dynamic/sessionsSource")
        const pinned = new Set(["old-pin", "new-from-head", "new-from-older"])
        const rows = pinnedSessionRows({
            pinned,
            queriedPinned: pinned,
            // Placeholder: the previous pin set's answer, which counts as no read at all.
            pinnedRows: [stream("old-pin")],
            pinnedAt: 0,
            headRows: [stream("new-from-head")],
            headAt: 100,
            olderRows: [stream("new-from-older")],
        })
        expect(ids(rows)).toEqual(["new-from-head", "new-from-older", "old-pin"])
    })

    it("lets a fresher head read update a pinned row's state", async () => {
        const {pinnedSessionRows} = await import("../../src/dynamic/sessionsSource")
        const pinned = new Set(["pin"])
        const rows = pinnedSessionRows({
            pinned,
            queriedPinned: pinned,
            pinnedRows: [stream("pin", false)],
            pinnedAt: 100,
            headRows: [stream("pin", true)],
            headAt: 200,
            olderRows: [],
        })
        expect((rows[0] as unknown as {flags: {is_running: boolean}}).flags.is_running).toBe(true)
    })

    it("still falls back for a pin past the 500-id cap, which the read never asked for", async () => {
        const {pinnedSessionRows} = await import("../../src/dynamic/sessionsSource")
        const rows = pinnedSessionRows({
            pinned: new Set(["queried", "past-cap"]),
            queriedPinned: new Set(["queried"]),
            pinnedRows: [stream("queried")],
            pinnedAt: 200,
            headRows: [],
            headAt: 100,
            olderRows: [stream("past-cap")],
        })
        expect(ids(rows)).toEqual(["past-cap", "queried"])
    })
})

describe("a pinned session deleted elsewhere", () => {
    beforeEach(() => {
        querySessions.mockReset()
        queryInteractions.mockReset()
        querySessions.mockImplementation(serve)
        queryInteractions.mockResolvedValue([])
        memory.clear()
        db = [
            {
                session_id: "pinned-1",
                agent: "agent-a",
                flags: {is_alive: false, is_running: false},
                created_at: NOW,
                updated_at: NOW,
            },
        ]
    })

    it("leaves the rail on the next pinned read, though the head still holds a copy", async () => {
        const rail = await mountRail(["pinned-1"])
        expect(rail.row("pinned-1")?.pinned).toBe(true)

        // Deleted on another device. Only the pinned read polls before the next check.
        db = []
        await new Promise((resolve) => setTimeout(resolve, 5))
        await rail.pollPins()

        expect(rail.row("pinned-1")).toBeUndefined()
        rail.unmount()
    })
})

describe("a pinned read that fails", () => {
    beforeEach(() => {
        querySessions.mockReset()
        queryInteractions.mockReset()
        querySessions.mockImplementation(serve)
        queryInteractions.mockResolvedValue([])
        memory.clear()
        db = [
            {
                session_id: "pinned-1",
                agent: "agent-a",
                flags: {is_alive: false, is_running: false},
                created_at: NOW,
                updated_at: NOW,
            },
        ]
    })

    it("keeps the pinned row from the head when the pinned read answers null", async () => {
        const rail = await mountRail(["pinned-1"])
        expect(rail.row("pinned-1")?.pinned).toBe(true)

        // `querySessions` answers null on failure instead of throwing, and TanStack stores that
        // as a successful read. It says nothing about which pins exist.
        querySessions.mockImplementation((args: {sessionIds?: string[]}) =>
            isPinnedRead(args) ? Promise.resolve(null) : serve(args),
        )
        await new Promise((resolve) => setTimeout(resolve, 5))
        await rail.pollPins()

        expect(rail.row("pinned-1")?.pinned).toBe(true)
        rail.unmount()
    })

    it("still drops a deleted pin when the pinned read succeeds with no rows", async () => {
        const rail = await mountRail(["pinned-1"])
        expect(rail.row("pinned-1")?.pinned).toBe(true)

        querySessions.mockImplementation((args: {sessionIds?: string[]}) =>
            isPinnedRead(args) ? Promise.resolve([]) : serve(args),
        )
        await new Promise((resolve) => setTimeout(resolve, 5))
        await rail.pollPins()

        expect(rail.row("pinned-1")).toBeUndefined()
        rail.unmount()
    })
})
