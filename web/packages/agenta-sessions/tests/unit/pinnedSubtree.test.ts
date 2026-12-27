/**
 * A pinned session's tree follows the pin: every session below it, read by parent with no other
 * predicate, so the list's filters and window cannot cut it. Read against the current pins, so an
 * unpinned session's tree leaves the pin at once. One rule decides placement and freshness for
 * every list that shows it.
 */
import type {SessionStream} from "@agenta/entities/session"
import {QueryClient} from "@tanstack/react-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const querySessionsFlatPage = vi.hoisted(() => vi.fn())
vi.mock("@agenta/entities/session", () => ({
    querySessionsFlatPage: (...args: unknown[]) => querySessionsFlatPage(...args),
    livenessPollInterval: (rows: SessionStream[] | null | undefined) =>
        rows?.some((row) => row.flags?.is_running) ? 2_000 : 60_000,
    MAX_SESSION_IDS_PER_QUERY: 500,
    SESSION_IDLE_POLL_MS: 60_000,
}))

import {
    pinnedSubtreeQueryOptions,
    pinnedSubtreeRows,
    splitPinnedSubtree,
} from "../../src/tree/pinnedSubtree"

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

/** The server: children by parent, newest first, paged by an offset cursor. */
const serve = (db: SessionStream[]) =>
    querySessionsFlatPage.mockImplementation(
        async ({
            callingSessionIds,
            limit,
            next,
        }: {
            callingSessionIds: string[]
            limit: number
            next?: string
        }) => {
            const all = db.filter((r) => callingSessionIds.includes(r.calling_session?.id ?? ""))
            const offset = Number(next ?? 0)
            const sessions = all.slice(offset, offset + limit)
            const more = offset + limit < all.length
            return {
                count: sessions.length,
                sessions,
                windowing: more ? {next: String(offset + limit)} : null,
            }
        },
    )
const asked = () => querySessionsFlatPage.mock.calls.map(([args]) => args)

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

describe("one list's split against the pins' trees", () => {
    const base = {listAt: 1, subtreeAt: 2, pinnedIds: new Set(["pin", "pin-b"])}

    it("grows a tree only under the list's own roots that are still pinned", () => {
        const subtreeRows = [
            row("kid", "pin"),
            row("kid-of-b", "pin-b"),
            row("kid-of-gone", "gone"),
        ]
        const split = splitPinnedSubtree({
            ...base,
            listRows: [row("kid-of-b", "pin-b"), row("plain", null)],
            subtreeRows,
            // "gone" was a root of this list but is no longer pinned; "pin-b" is not this list's.
            roots: ["pin", "gone"],
        })
        expect(ids(split.subtree)).toEqual(["kid"])
        expect(ids(split.rest)).toEqual(["kid-of-b", "plain"])
    })

    it("shows each row once: the list's copy leaves the list", () => {
        const split = splitPinnedSubtree({
            ...base,
            listRows: [row("kid", "pin"), row("plain", null)],
            subtreeRows: [row("kid", "pin")],
            roots: ["pin"],
        })
        expect(ids(split.subtree)).toEqual(["kid"])
        expect(ids(split.rest)).toEqual(["plain"])
        expect([...split.ids]).toEqual(["kid"])
    })

    it("keeps a list update that arrived between two subtree pages", () => {
        const child = row("kid", "pin")
        const earlyPage = {...child, pageReadAt: 1}
        const split = splitPinnedSubtree({
            ...base,
            roots: ["pin"],
            listAt: 2,
            subtreeAt: 3,
            listRows: [child],
            subtreeRows: [earlyPage],
        })
        expect(split.subtree[0]).toBe(child)
    })

    it("shows the freshest copy: the list's when the list answered later", () => {
        const stale = row("kid", "pin")
        const fresh = {...row("kid", "pin"), flags: {is_running: true}} as SessionStream
        const at = (listAt: number, subtreeAt: number) =>
            splitPinnedSubtree({
                ...base,
                listAt,
                subtreeAt,
                listRows: [fresh],
                subtreeRows: [stale],
                roots: ["pin"],
            }).subtree[0]
        expect(at(3, 2)).toBe(fresh)
        expect(at(1, 2)).toBe(stale)
        // Placeholder data reads as 0: any landed read is fresher.
        expect(at(0, 2)).toBe(stale)
    })
})

describe("the read of the rows below the pins", () => {
    beforeEach(() => {
        querySessionsFlatPage.mockReset()
    })

    it("reads by parent, with no filter, until no new session comes back, however deep", async () => {
        // A chain twelve levels deep below the pin.
        const chain = Array.from({length: 12}, (_, i) =>
            row(`d${i}`, i === 0 ? "pin" : `d${i - 1}`),
        )
        serve([...chain, row("x", "elsewhere")])
        const rows = await pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()
        expect(ids(rows)).toEqual(ids(chain))
        for (const args of asked()) {
            expect(Object.keys(args).sort()).toEqual(
                [
                    "abortSignal",
                    "callingSessionIds",
                    "includeArchived",
                    "limit",
                    "lowPriority",
                    "order",
                    "projectId",
                ]
                    .concat(args.next ? ["newest", "next"] : [])
                    .sort(),
            )
            expect(args.includeArchived).toBe(false)
        }
    })

    it("follows the cursor: a child on page two, and its own child, are read", async () => {
        const kids = Array.from({length: 150}, (_, i) => row(`k${i}`, "pin"))
        serve([...kids, row("g", "k140")])
        const rows = await pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()
        expect(rows.map((r) => r.session_id)).toContain("k140")
        expect(rows.map((r) => r.session_id)).toContain("g")
    })

    it("reads at most 500 rows per refresh, one request at a time", async () => {
        const kids = Array.from({length: 700}, (_, i) => row(`k${i}`, "pin"))
        serve(kids)
        let inFlight = 0
        let most = 0
        const inner = querySessionsFlatPage.getMockImplementation()!
        querySessionsFlatPage.mockImplementation(async (args) => {
            most = Math.max(most, ++inFlight)
            await new Promise((resolve) => setTimeout(resolve, 0))
            inFlight--
            return inner(args)
        })
        const rows = await pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()
        expect(rows).toHaveLength(500)
        expect(most).toBe(1)
        expect(asked().every((args) => args.limit <= 100)).toBe(true)
    })

    it("makes at most 20 requests per refresh, also down a one-child-per-level chain", async () => {
        const chain = Array.from({length: 40}, (_, i) =>
            row(`d${i}`, i === 0 ? "pin" : `d${i - 1}`),
        )
        serve(chain)
        const rows = await pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()
        expect(asked()).toHaveLength(20)
        expect(rows).toHaveLength(20)
    })

    it("counts the rows read, also those validation dropped, against the budget", async () => {
        // Every page full on the server, every row rejected by the frontend schema.
        querySessionsFlatPage.mockImplementation(async ({limit}: {limit: number}) => ({
            count: limit,
            sessions: [],
            windowing: {next: "more"},
        }))
        await pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()
        expect(asked()).toHaveLength(5)
    })

    it("stops when the read is cancelled, and hands the signal to each request", async () => {
        const kids = Array.from({length: 300}, (_, i) => row(`k${i}`, "pin"))
        serve(kids)
        const controller = new AbortController()
        const inner = querySessionsFlatPage.getMockImplementation()!
        querySessionsFlatPage.mockImplementation(async (args) => {
            controller.abort()
            return inner(args)
        })
        await expect(
            pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn({signal: controller.signal}),
        ).rejects.toThrow()
        expect(asked()).toHaveLength(1)
        expect(asked()[0].abortSignal).toBe(controller.signal)
    })

    it("asks about at most 500 parents per request", async () => {
        serve([])
        const pins = Array.from(
            {length: 1200},
            (_, index) => `pin-${String(index).padStart(4, "0")}`,
        )
        await pinnedSubtreeQueryOptions("p1", pins, true).queryFn()
        // The pins are capped at 500 first, as the pinned read caps them.
        expect(asked().map((args) => args.callingSessionIds.length)).toEqual([500])
    })

    it("keeps a pin below a pin as a link, so its tree still reaches the pin above once unpinned", async () => {
        serve([row("c", "p"), row("g", "c")])
        const rows = await pinnedSubtreeQueryOptions("p1", ["p", "c"], true).queryFn()
        expect(ids(rows)).toEqual(["c", "g"])
        // Not walked twice: "c" is asked about once, as a pin.
        expect(asked().flatMap((args) => args.callingSessionIds)).toEqual(["c", "p", "g"])
        expect(ids(pinnedSubtreeRows(rows, new Set(["p", "c"])))).toEqual(["g"])
        // "c" unpinned, read not yet re-keyed: "g" stays under "c" under "p".
        expect(ids(pinnedSubtreeRows(rows, new Set(["p"])))).toEqual(["c", "g"])
    })

    it("fails rather than answering with a partial tree", async () => {
        querySessionsFlatPage
            .mockResolvedValueOnce({count: 1, sessions: [row("c1", "pin")], windowing: null})
            .mockResolvedValueOnce(null)
        await expect(pinnedSubtreeQueryOptions("p1", ["pin"], true).queryFn()).rejects.toThrow()
    })

    it("has its own key: a pinned-read invalidation does not rerun the walk", async () => {
        const client = new QueryClient()
        const options = pinnedSubtreeQueryOptions("p1", ["b", "a"], true)
        expect(options.queryKey).toEqual(["pinned-session-subtree", "p1", ["a", "b"]])
        client.setQueryData(options.queryKey, [])
        await client.invalidateQueries({queryKey: ["sidebar-sessions-pinned"]})
        expect(client.getQueryState(options.queryKey)?.isInvalidated).toBe(false)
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
