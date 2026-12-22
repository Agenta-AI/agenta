import {describe, expect, it} from "vitest"

import {pinnedSessionListArgs, sessionsListPending} from "../../src/state/useSessionsList"

describe("pinnedSessionListArgs", () => {
    // A pin is an explicit user request and overrides every filter the reader set: origin (a
    // pinned automation session or sub-session must still show), the activity window, the
    // archive views, status, and the filter menu's agent. Only two things still narrow the pins:
    // the route's own agent (`/apps/[app_id]/sessions` lists that agent's sessions, pins
    // included) and the search text, so a search that matches no pin says so. It also needs the
    // `trigger` expansion regardless of the surface's own policy: a human-mode surface never
    // requests it, so a pinned automation row's name would otherwise never resolve and fall
    // back to "Missing schedule".
    const shared = {
        originPolicy: "exclude-trigger-and-calling-session" as const,
        expansions: ["last_message"] as const,
        search: "refund",
        agentId: "agent-from-filter",
        status: "waiting" as const,
        includeArchived: false,
        archivedOnly: true,
        activityFloor: "2026-09-01T00:00:00Z",
        waitingSessionIds: ["waiting-1"],
    }

    it("clears every filter but the search, and keeps no filter-menu agent", () => {
        expect(pinnedSessionListArgs(shared, ["pin-1", "pin-2"], null)).toEqual({
            originPolicy: "all",
            expansions: ["last_message", "trigger"],
            search: "refund",
            agentId: null,
            status: "all",
            includeArchived: true,
            archivedOnly: false,
            activityFloor: undefined,
            waitingSessionIds: undefined,
            sessionIds: ["pin-1", "pin-2"],
            enabled: true,
        })
    })

    it("keeps the route's agent", () => {
        expect(pinnedSessionListArgs(shared, ["pin-1"], "agent-from-route").agentId).toBe(
            "agent-from-route",
        )
    })

    it("does not duplicate the trigger expansion when the surface already requests it", () => {
        const automations = {
            originPolicy: "trigger-only" as const,
            expansions: ["last_message", "trigger"] as const,
        }
        expect(pinnedSessionListArgs(automations, ["pin-1"], undefined)).toEqual({
            originPolicy: "all",
            expansions: ["last_message", "trigger"],
            agentId: null,
            status: "all",
            activityFloor: undefined,
            archivedOnly: false,
            includeArchived: true,
            waitingSessionIds: undefined,
            sessionIds: ["pin-1"],
            enabled: true,
        })
    })

    it("disables the pinned query when there are no pins", () => {
        const empty = {originPolicy: "trigger-only" as const, expansions: [] as const}
        expect(pinnedSessionListArgs(empty, [], null)).toMatchObject({
            expansions: ["trigger"],
            sessionIds: [],
            enabled: false,
        })
    })
})

describe("sessionsListPending", () => {
    // Under "Waiting" on a cold page the pins can load while the main list still waits for the
    // interactions lookup. Loaded pins must not be replaced by the table's skeleton.
    it("shows loaded pins while the main list is still pending", () => {
        expect(sessionsListPending({listPending: true, pinnedRows: 2})).toBe(false)
    })

    it("shows the loading state while nothing has loaded", () => {
        expect(sessionsListPending({listPending: true, pinnedRows: 0})).toBe(true)
    })

    it("is never pending once the main list has loaded", () => {
        expect(sessionsListPending({listPending: false, pinnedRows: 0})).toBe(false)
        expect(sessionsListPending({listPending: false, pinnedRows: 3})).toBe(false)
    })
})
