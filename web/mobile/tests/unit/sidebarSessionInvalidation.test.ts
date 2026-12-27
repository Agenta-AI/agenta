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

/** The head key, as `sessionQueries` builds it. */
const headKey = ["sidebar-sessions", PROJECT, "latest", {}, null, 100] as const

/** The tail key. Same prefix, with the slot that tells them apart in position two. */
const tailKey = ["sidebar-sessions", PROJECT, "older", {}, null, 3] as const

describe("isSidebarSessionHeadQuery", () => {
    it("matches the head window", () => {
        expect(isSidebarSessionHeadQuery(headKey)).toBe(true)
    })

    it("skips the paging tail", () => {
        expect(isSidebarSessionHeadQuery(tailKey)).toBe(false)
    })

    it("leaves the rail's other query families alone", () => {
        expect(isSidebarSessionHeadQuery(["sidebar-sessions-pinned", PROJECT])).toBe(false)
        expect(isSidebarSessionHeadQuery(["sidebar-sessions-waiting", PROJECT])).toBe(false)
    })
})

/** The agent pane's first page is read again; the Sessions page's infinite list is not. */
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

    it("matches the agent pane's list in this project", () => {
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
