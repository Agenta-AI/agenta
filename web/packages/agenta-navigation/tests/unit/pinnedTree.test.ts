import {QueryClient} from "@tanstack/react-query"
import {createStore, type PrimitiveAtom} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

interface Row {
    session_id: string
    agent: string
    calling_session?: {id: string}
    flags: {is_running: boolean}
    updated_at: string
}
interface Params {
    sessionIds?: string[]
    callingSessionIds?: string[]
    references?: {id: string}[]
    oldest?: string
}
const server = vi.hoisted(() => ({rows: [] as unknown[], treeDown: false, treeReads: 0}))

vi.mock("@agenta/entities/session", () => ({
    MAX_SESSION_IDS_PER_QUERY: 500,
    SESSION_IDLE_POLL_MS: 60_000,
    livenessPollInterval: () => false,
    querySessionsFlatPage: async (params: Params) => {
        const {sessionIds, callingSessionIds, references, oldest} = params
        if (callingSessionIds) server.treeReads++
        if (callingSessionIds && server.treeDown) return null
        const sessions = (server.rows as Row[]).filter(
            (row) =>
                (!sessionIds || sessionIds.includes(row.session_id)) &&
                (!callingSessionIds || callingSessionIds.includes(row.calling_session?.id ?? "")) &&
                (!references || references.some(({id}) => id === row.agent)) &&
                (!oldest || row.updated_at >= oldest),
        )
        return {sessions, count: sessions.length, total: sessions.length}
    },
}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        appWorkflowsListQueryAtom: atom({data: {refs: [{id: "a"}, {id: "b"}]}}),
        builderAgentWorkflowIdAtom: atom(null),
        workflowMolecule: {selectors: {artifactName: () => atom(null)}},
    }
})
vi.mock("@agenta/sessions/row", () => ({
    isAutomationSession: () => false,
    sessionActivityAt: (row: Row) => row.updated_at,
    sessionOpenTarget: (row: Row) => ({appId: row.agent}),
}))
vi.mock("../../../agenta-sessions/src/row/sessionOpenTarget", () => ({
    sessionOpenTarget: (row: Row) => ({appId: row.agent}),
}))
vi.mock("@agenta/sessions/state", async () => ({
    actionableInteractionsQueryOptions: () => ({queryKey: ["waiting"], queryFn: async () => []}),
    pinnedSessionIdsAtom: (await import("jotai")).atom<string[]>([]),
}))
vi.mock("@agenta/shared/state", async () => {
    const {atom} = await import("jotai")
    return {idleReadyAtom: atom(true), projectIdAtom: atom("p")}
})

const {pinnedSessionIdsAtom} = await import("@agenta/sessions/state")
const {groupSessions} = await import("../../src/sidebar/sessionGroups")
const {MAIN_SESSIONS_SCOPE, sessionFiltersAtomFamily} =
    await import("../../src/sidebar/sessionFilters")
const {agentSessionsScope} = await import("../../src/sidebar/sessionQueries")
const {retryPinnedSessionsAtomFamily, sessionListAtomFamily} =
    await import("../../src/sidebar/sessionList")

const OLD = "2020-01-01T00:00:00Z"
const row = (id: string, parent?: string, {agent = "a", at = OLD} = {}): Row => ({
    session_id: id,
    agent,
    calling_session: parent ? {id: parent} : undefined,
    flags: {is_running: false},
    updated_at: at,
})

describe("the tree of a pinned session", () => {
    let store: ReturnType<typeof createStore>
    const setPins = (ids: string[]) =>
        store.set(pinnedSessionIdsAtom as unknown as PrimitiveAtom<string[]>, ids)
    const list = (scope: string) => {
        const data = store.get(sessionListAtomFamily(scope))
        if (data.kind !== "ready") throw new Error(data.kind)
        return data
    }
    const underPins = (scope: string) =>
        list(scope).sessions.flatMap((session) => (session.underPin ? session.sessionId : []))
    const mount = async (pins: string[], scope = MAIN_SESSIONS_SCOPE, childSessions = true) => {
        setPins(pins)
        store.sub(sessionListAtomFamily(scope), () => undefined)
        store.set(sessionFiltersAtomFamily(scope), {childSessions})
        await vi.waitFor(() => expect(list(scope).sessions).not.toHaveLength(0))
        await new Promise((resolve) => setTimeout(resolve, 30))
    }

    beforeEach(() => {
        const now = new Date().toISOString()
        server.treeDown = false
        server.treeReads = 0
        server.rows = [
            row("pin"),
            row("old", "pin"),
            row("recent", "pin", {at: now}),
            row("grandchild", "old", {agent: "b"}),
            row("gone", "pin", {agent: "archived"}),
            row("kept", "gone"),
            row("plain", undefined, {at: now}),
        ]
        store = createStore()
        store.set(queryClientAtom, new QueryClient({defaultOptions: {queries: {retry: false}}}))
    })

    it("stands in Pinned past the filters, each session once", async () => {
        await mount(["pin"])
        const {sessions} = list(MAIN_SESSIONS_SCOPE)
        const groups = groupSessions(sessions, {groupBy: "agent", type: "chat"}, Date.now())
        expect(
            groups.map(({key, sessions}) => [key, sessions.map((s) => s.sessionId).sort()]),
        ).toEqual([
            ["pinned", ["grandchild", "kept", "old", "pin", "recent"]],
            ["agent:a", ["plain"]],
        ])
        // The archived agent's own session goes; what it started moves up to the pin.
        expect(sessions.find((s) => s.sessionId === "kept")?.parentId).toBe("pin")
    })

    it("holds only the agent's sessions in that agent's sidebar, and counts them as shown", async () => {
        const scope = agentSessionsScope("a")
        await mount(["pin"], scope)
        expect(underPins(scope)).not.toContain("grandchild")
        expect(underPins(scope)).toContain("old")
        expect(list(scope).olderCount ?? 0).toBe(0)
    })

    it("goes back under the filters at once when the pin goes", async () => {
        await mount(["pin"])
        setPins([])
        expect(underPins(MAIN_SESSIONS_SCOPE)).toEqual([])
        expect(list(MAIN_SESSIONS_SCOPE).sessions.map((s) => s.sessionId)).not.toContain("old")
    })

    it("is not read while started sessions are hidden", async () => {
        await mount(["pin"], MAIN_SESSIONS_SCOPE, false)
        expect(server.treeReads).toBe(0)
        expect(underPins(MAIN_SESSIONS_SCOPE)).toEqual([])
    })

    it("keeps the pin when it does not load, and reads again on retry", async () => {
        server.treeDown = true
        await mount(["pin"])
        await vi.waitFor(() => expect(list(MAIN_SESSIONS_SCOPE).pins).toBe("failed"))
        expect(list(MAIN_SESSIONS_SCOPE).sessions.map((s) => s.sessionId)).toContain("pin")
        server.treeDown = false
        store.set(retryPinnedSessionsAtomFamily(MAIN_SESSIONS_SCOPE))
        await vi.waitFor(() => expect(underPins(MAIN_SESSIONS_SCOPE)).toContain("old"))
        expect(list(MAIN_SESSIONS_SCOPE).pins).toBe("ready")
    })
})
