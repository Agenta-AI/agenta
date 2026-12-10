/**
 * A pinned session's tree follows the pin: every session below it, read by parent with no other
 * predicate, so the list's filters and window cannot cut it. Read against the current pins, so an
 * unpinned session's tree leaves the pin at once.
 */
import type {SessionStream} from "@agenta/entities/session"
import {QueryClient} from "@tanstack/react-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const querySessions = vi.hoisted(() => vi.fn())
vi.mock("@agenta/entities/session", () => ({
    querySessions: (...args: unknown[]) => querySessions(...args),
    livenessPollInterval: (rows: SessionStream[] | null | undefined) =>
        rows?.some((row) => row.flags?.is_running) ? 2_000 : 60_000,
}))

import {pinnedSubtreeQueryOptions, pinnedSubtreeRows} from "../../src/tree/pinnedSubtree"

const AGENT_A = "11111111-1111-4111-8111-111111111111"
const AGENT_B = "22222222-2222-4222-8222-222222222222"

const row = (
    id: string,
    parent: string | null,
    agent = AGENT_A,
    updatedAt = "2026-01-01T00:00:00Z",
): SessionStream =>
    ({
        session_id: id,
        calling_session: parent ? {id: parent} : null,
        references: [{id: agent, key: "workflow"}],
        updated_at: updatedAt,
        flags: {is_running: false, is_alive: false},
    }) as unknown as SessionStream

const ids = (rows: readonly SessionStream[]) => rows.map((r) => r.session_id).sort()

describe("the rows below the pins", () => {
    const rows = [
        row("child", "pin"),
        row("grandchild", "child"),
        row("other", "not-pinned"),
        row("pinned-child", "pin"),
    ]

    it("takes children and grandchildren of a pin, and leaves out a pinned row", () => {
        expect(ids(pinnedSubtreeRows(rows, new Set(["pin", "pinned-child"])))).toEqual([
            "child",
            "grandchild",
        ])
    })

    it("takes nothing once the pin is gone, though the read still holds the rows", () => {
        expect(pinnedSubtreeRows(rows, new Set())).toEqual([])
        expect(pinnedSubtreeRows(rows, new Set(["something-else"]))).toEqual([])
    })

    it("stops at a cycle in bad data", () => {
        const loop = [row("a", "b"), row("b", "a")]
        expect(pinnedSubtreeRows(loop, new Set(["pin"]))).toEqual([])
    })

    it("keeps one agent's sessions, and only through that agent's sessions", () => {
        const mixed = [
            row("a-child", "pin"),
            row("b-child", "pin", AGENT_B),
            row("a-under-b", "b-child"),
        ]
        expect(ids(pinnedSubtreeRows(mixed, new Set(["pin"]), AGENT_A))).toEqual(["a-child"])
    })
})

describe("the read of the rows below the pins", () => {
    beforeEach(() => {
        querySessions.mockReset()
    })

    it("reads level by level by parent, with no filter, until no new session comes back", async () => {
        const db = [row("c1", "pin"), row("c2", "pin"), row("g1", "c1"), row("x", "elsewhere")]
        querySessions.mockImplementation(async ({callingSessionIds}) =>
            db.filter((r) => callingSessionIds.includes(r.calling_session?.id)),
        )
        const options = pinnedSubtreeQueryOptions("p1", ["pin"], true)
        expect(ids(await options.queryFn())).toEqual(["c1", "c2", "g1"])
        const calls = querySessions.mock.calls.map(([args]) => args)
        expect(calls.map((args) => args.callingSessionIds)).toEqual([["pin"], ["c1", "c2"], ["g1"]])
        for (const args of calls) {
            expect(args).toEqual({
                projectId: "p1",
                callingSessionIds: args.callingSessionIds,
                includeArchived: false,
                lowPriority: true,
            })
        }
    })

    it("keeps a pin below a pin as a link, so its tree still reaches the pin above once unpinned", async () => {
        const db = [row("c", "p"), row("g", "c")]
        querySessions.mockImplementation(async ({callingSessionIds}) =>
            db.filter((r) => callingSessionIds.includes(r.calling_session?.id)),
        )
        const rows = await pinnedSubtreeQueryOptions("p1", ["p", "c"], true).queryFn()
        expect(ids(rows)).toEqual(["c", "g"])
        // Not walked twice: "c" is asked about once, as a pin.
        expect(querySessions).toHaveBeenCalledTimes(2)
        // Still pinned: "c" shows as a pin, "g" under it.
        expect(ids(pinnedSubtreeRows(rows, new Set(["p", "c"])))).toEqual(["g"])
        // "c" unpinned, read not yet re-keyed: "g" stays under "c" under "p".
        expect(ids(pinnedSubtreeRows(rows, new Set(["p"])))).toEqual(["c", "g"])
    })

    it("splits a level into requests of at most 500 parents", async () => {
        querySessions.mockResolvedValue([])
        const pins = Array.from(
            {length: 1200},
            (_, index) => `pin-${String(index).padStart(4, "0")}`,
        )
        await pinnedSubtreeQueryOptions("p1", pins, true).queryFn()
        // The pins are capped at 500 first, as the pinned read caps them.
        expect(querySessions.mock.calls.map(([args]) => args.callingSessionIds.length)).toEqual([
            500,
        ])
        querySessions.mockReset()
        const kids = Array.from({length: 700}, (_, index) => row(`kid-${index}`, "pin"))
        querySessions.mockImplementation(async ({callingSessionIds}) =>
            callingSessionIds.includes("pin") ? kids : [],
        )
        await pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()
        expect(querySessions.mock.calls.map(([args]) => args.callingSessionIds.length)).toEqual([
            1, 500, 200,
        ])
    })

    it("fails rather than answering with a partial tree", async () => {
        querySessions.mockResolvedValueOnce([row("c1", "pin")]).mockResolvedValueOnce(null)
        await expect(pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()).rejects.toThrow()
    })

    it("sits under the pinned read's key, so its refreshes reach these rows too", () => {
        const client = new QueryClient()
        const options = pinnedSubtreeQueryOptions("p1", ["b", "a"], true)
        expect(options.queryKey).toEqual(["sidebar-sessions-pinned", "p1", "subtree", ["a", "b"]])
        client.setQueryData(options.queryKey, [])
        expect(
            client.getQueryCache().findAll({queryKey: ["sidebar-sessions-pinned"]}),
        ).toHaveLength(1)
    })

    it("reads nothing while child sessions are hidden or nothing is pinned", () => {
        expect(pinnedSubtreeQueryOptions("p1", ["pin"], false).enabled).toBe(false)
        expect(pinnedSubtreeQueryOptions("p1", [], true).enabled).toBe(false)
        expect(pinnedSubtreeQueryOptions("", ["pin"], true).enabled).toBe(false)
    })

    it("polls as the pins poll: fast while a session below runs", () => {
        const options = pinnedSubtreeQueryOptions("p1", ["pin"], true)
        const running = {...row("c1", "pin"), flags: {is_running: true}} as SessionStream
        expect(options.refetchInterval({state: {data: [running]}})).toBe(2_000)
        expect(options.refetchInterval({state: {data: []}})).toBe(60_000)
    })
})
