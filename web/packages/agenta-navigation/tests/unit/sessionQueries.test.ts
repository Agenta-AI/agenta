import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

interface Row {
    session_id: string
    updated_at: string
}
interface Params {
    references?: {id: string}[]
    archivedOnly?: boolean
    newest?: string
    next?: string
    limit: number
}
const server = vi.hoisted(() => ({rowsOf: {} as Record<string, unknown[]>}))

vi.mock("@agenta/entities/session", () => ({
    livenessPollInterval: () => false,
    querySessionsFlatPage: async ({references, archivedOnly, newest, next, limit}: Params) => {
        const all = (archivedOnly ? [] : server.rowsOf[references?.[0].id ?? "all"]) as Row[]
        const rows = all.filter((row) => !newest || row.updated_at < newest)
        const from = Number(next ?? 0)
        const sessions = rows.slice(from, from + limit)
        const more = from + limit < rows.length
        return {
            sessions,
            count: sessions.length,
            windowing: more ? {next: String(from + limit), newest} : undefined,
        }
    },
}))
vi.mock("@agenta/sessions/state", async () => ({
    actionableInteractionsQueryOptions: () => ({}),
    pinnedSessionIdsAtom: (await import("jotai")).atom([]),
}))
vi.mock("@agenta/shared/state", async () => {
    const {atom} = await import("jotai")
    return {idleReadyAtom: atom(true), projectIdAtom: atom("p")}
})

const {
    MAIN_SESSIONS_SCOPE: SCOPE,
    activeSessionFiltersAtomFamily,
    sessionFiltersAtomFamily,
} = await import("../../src/sidebar/sessionFilters")
const {latestSessionsQueryAtomFamily, loadOlderSessionsAtomFamily, olderSessionsQueryAtomFamily} =
    await import("../../src/sidebar/sessionQueries")

/** `count` sessions, one each `minutes`. */
const sessions = (name: string, count: number, minutes: number): Row[] =>
    Array.from({length: count}, (_, at) => ({
        session_id: `${name}${at}`,
        updated_at: new Date(Date.UTC(2030, 0, 30) - at * minutes * 60_000).toISOString(),
    }))

describe("session filter defaults", () => {
    it.each([SCOPE, "agent-1"])("%s starts with chats only, and counts no filter", (scope) => {
        const store = createStore()
        expect(store.get(sessionFiltersAtomFamily(scope)).type).toBe("chat")
        expect(store.get(activeSessionFiltersAtomFamily(scope))).toEqual([])
    })
})

describe("older pages of the session list", () => {
    let store: ReturnType<typeof createStore>
    const idsOf = (family: typeof latestSessionsQueryAtomFamily) =>
        (store.get(family(SCOPE)).data?.rows ?? []).map((row) => row.session_id)
    const loadOlder = async (first: string) => {
        await vi.waitFor(() => expect(idsOf(latestSessionsQueryAtomFamily)).toContain(first))
        store.set(loadOlderSessionsAtomFamily(SCOPE))
        await vi.waitFor(() => expect(idsOf(olderSessionsQueryAtomFamily)).not.toHaveLength(0))
    }

    beforeEach(() => {
        server.rowsOf = {
            all: sessions("s", 140, 60),
            busy: sessions("busy", 200, 1),
            quiet: sessions("quiet", 60, 600),
            calm: sessions("calm", 60, 600),
        }
        store = createStore()
        store.set(queryClientAtom, new QueryClient())
        store.sub(latestSessionsQueryAtomFamily(SCOPE), () => undefined)
        store.sub(olderSessionsQueryAtomFamily(SCOPE), () => undefined)
    })

    it("go when a filter changes", async () => {
        await loadOlder("s0")
        store.set(sessionFiltersAtomFamily(SCOPE), {archivedOnly: true})
        await vi.waitFor(() => expect(idsOf(latestSessionsQueryAtomFamily)).toEqual([]))
        expect(idsOf(olderSessionsQueryAtomFamily)).toEqual([])
    })

    it("follow the first page of a busy agent with no gap", async () => {
        store.set(sessionFiltersAtomFamily(SCOPE), {
            archivedOnly: false,
            agentIds: ["busy", "quiet", "calm"],
        })
        await loadOlder("busy0")
        const read = new Set([
            ...idsOf(latestSessionsQueryAtomFamily),
            ...idsOf(olderSessionsQueryAtomFamily),
        ])
        expect(read).toContain("busy49")
        expect(read).toContain("busy50")
    })
})
