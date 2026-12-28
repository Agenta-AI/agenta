/**
 * A turn start and a turn settle both invalidate the rail's session queries. The rail's paging
 * tail re-reads every page it has loaded, one request per page, so a prefix match on
 * `sidebar-sessions` turned one lifecycle event into up to twelve requests. The matcher has to
 * hit the head window and skip the tail.
 */
import {describe, expect, it} from "vitest"

import {
    isSessionListFirstPageQuery,
    isSidebarSessionHeadQuery,
} from "@/features/chat/useSessionWatch"

const PROJECT = "project-1"

/** The head key, as `sessionsSource` builds it. */
const headKey = ["sidebar-sessions", PROJECT, [] as string[], "all", "7d", "chat", null] as const

/** The tail key. Same prefix, with the slot that tells them apart in position two. */
const tailKey = [
    "sidebar-sessions",
    PROJECT,
    "older",
    [] as string[],
    "all",
    "7d",
    "chat",
    null,
    3,
    null,
] as const

describe("isSidebarSessionHeadQuery", () => {
    it("matches the head window", () => {
        expect(isSidebarSessionHeadQuery(headKey)).toBe(true)
    })

    it("skips the paging tail", () => {
        expect(isSidebarSessionHeadQuery(tailKey)).toBe(false)
    })

    it("matches a head window under any facet, since only the tail marks that slot", () => {
        expect(
            isSidebarSessionHeadQuery([
                "sidebar-sessions",
                PROJECT,
                ["agent-1"],
                "waiting",
                "24h",
                "automation",
                ["session-1"],
            ]),
        ).toBe(true)
    })

    it("leaves the rail's other query families alone", () => {
        expect(isSidebarSessionHeadQuery(["sidebar-sessions-pinned", PROJECT])).toBe(false)
        expect(isSidebarSessionHeadQuery(["sidebar-sessions-waiting", PROJECT])).toBe(false)
    })
})

/**
 * The agent sidebar reads its list and its pins as first pages of the session list
 * (`agentSessionsQuery`). A lifecycle or interaction event has to reach them as it reaches the
 * main rail, or the agent sidebar's dot trails the run until its next poll. The Sessions page's
 * infinite list shares the `session-list` prefix but not the marker: re-reading it would re-read
 * every page it has loaded.
 */
describe("isSessionListFirstPageQuery", () => {
    const firstPage = (projectId: string) => [
        "session-list",
        projectId,
        "",
        "agent-1",
        true,
        false,
        null,
        true,
        null,
        ["pin-1"],
        null,
        null,
        null,
        ["trigger"],
        true,
        "descending",
        1,
        "first-page",
    ]

    it("matches the agent sidebar's list and pinned reads in this project", () => {
        expect(isSessionListFirstPageQuery(firstPage(PROJECT), PROJECT)).toBe(true)
    })

    it("leaves another project's first pages alone", () => {
        expect(isSessionListFirstPageQuery(firstPage("project-2"), PROJECT)).toBe(false)
    })

    it("skips the Sessions page's infinite list and the main rail", () => {
        expect(isSessionListFirstPageQuery(["session-list", PROJECT, "", null], PROJECT)).toBe(
            false,
        )
        expect(isSessionListFirstPageQuery(["sidebar-sessions-pinned", PROJECT], PROJECT)).toBe(
            false,
        )
    })
})
