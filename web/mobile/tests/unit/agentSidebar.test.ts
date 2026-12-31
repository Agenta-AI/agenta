// @vitest-environment jsdom
import type {SessionStream} from "@agenta/entities/session"
import type {SidebarSessionFilters} from "@agenta/navigation"
import {arrangeSessionTree} from "@agenta/sessions/tree"
import {afterEach, describe, expect, it, vi} from "vitest"

import {orderAgentsLikeMainSidebar} from "../../src/features/agent-sidebar/agentOrder"
import {
    agentSessionsNarrowing,
    agentSessionsPinSplit,
    totalOutsidePins,
    matchesAgentSessionsNarrowing,
} from "../../src/features/agent-sidebar/agentSessionsQuery"
import {
    agentSidebarItems,
    agentSidebarSelectedKey,
} from "../../src/features/agent-sidebar/agentSidebarItems"
import {sidebarAfterRoute} from "../../src/features/agent-sidebar/agentSidebarRoute"
import {groupByDay} from "../../src/features/agent-sidebar/dayGroups"
import {
    clearSidebarChange,
    MAIN_SIDEBAR,
    SELECTED_SIDEBAR_KEY,
    sidebarChangePending,
    openAgentSidebar,
    parseSelectedSidebar,
    openMainSidebar,
    setSelectedSidebar,
} from "../../src/features/agent-sidebar/selectedSidebar"
import {switchTarget} from "../../src/features/agent-sidebar/switchAgent"
import {sidebarEnterFrom} from "../../src/features/nav/railScope"

const SESSION = "/w/[workspace_id]/p/[project_id]/sessions/[session_id]"
const AGENT = "/w/[workspace_id]/p/[project_id]/agents/[agent_id]"
const BUILDER = "/w/[workspace_id]/p/[project_id]/builder/[[...chat]]"
const shown = {kind: "agent", agentId: "a1", from: "main"} as const

afterEach(() => window.sessionStorage.clear())

describe("which sidebar a browser tab shows", () => {
    it("shows the main sidebar for a shared link: a new tab has nothing stored", () => {
        expect(parseSelectedSidebar(window.sessionStorage.getItem(SELECTED_SIDEBAR_KEY))).toEqual(
            MAIN_SIDEBAR,
        )
    })

    it("keeps the agent sidebar across a reload of the tab", () => {
        openAgentSidebar("a1", "agents")
        expect(parseSelectedSidebar(window.sessionStorage.getItem(SELECTED_SIDEBAR_KEY))).toEqual({
            kind: "agent",
            agentId: "a1",
            from: "agents",
        })
        openMainSidebar()
        expect(window.sessionStorage.getItem(SELECTED_SIDEBAR_KEY)).toBeNull()
    })

    it("reads a broken stored value as the main sidebar", () => {
        expect(parseSelectedSidebar("{not json")).toEqual(MAIN_SIDEBAR)
        expect(parseSelectedSidebar('{"kind":"agent"}')).toEqual(MAIN_SIDEBAR)
    })
})

describe("the sidebar after a page change", () => {
    it("keeps the main sidebar when a session opens from it", () => {
        expect(sidebarAfterRoute(MAIN_SIDEBAR, SESSION, "a2")).toBeNull()
    })

    it("shows the main sidebar on a page that is not an agent page", () => {
        expect(sidebarAfterRoute(shown, "/w/[workspace_id]/p/[project_id]/settings", null)).toEqual(
            MAIN_SIDEBAR,
        )
        expect(sidebarAfterRoute(shown, "/w/[workspace_id]/p/[project_id]/agents", null)).toEqual(
            MAIN_SIDEBAR,
        )
    })

    it("switches to the agent of a page of another agent", () => {
        expect(sidebarAfterRoute(shown, SESSION, "a2")).toEqual({
            kind: "agent",
            agentId: "a2",
            from: "main",
        })
    })

    it("keeps the agent sidebar on its own agent's pages, and while the agent is not known", () => {
        expect(sidebarAfterRoute(shown, AGENT, "a1")).toBeNull()
        expect(sidebarAfterRoute(shown, SESSION, null)).toBeNull()
    })
})

describe("the builder sidebar choice", () => {
    const builder = {kind: "builder"} as const
    const route = "/w/[workspace_id]/p/[project_id]/builder/[[...chat]]"

    it("keeps the builder sidebar across reload and clears it on Back", () => {
        setSelectedSidebar(builder)
        expect(parseSelectedSidebar(window.sessionStorage.getItem(SELECTED_SIDEBAR_KEY))).toEqual(
            builder,
        )
        openMainSidebar()
        expect(parseSelectedSidebar(window.sessionStorage.getItem(SELECTED_SIDEBAR_KEY))).toEqual({
            kind: "main",
        })
    })

    it("keeps the chosen sidebar when opening another builder chat", () => {
        expect(sidebarAfterRoute(builder, route, null)).toBeNull()
        expect(sidebarAfterRoute(MAIN_SIDEBAR, route, null)).toBeNull()
        expect(sidebarAfterRoute(shown, route, null)).toBeNull()
    })

    it.each(["/w/[workspace_id]/p/[project_id]", AGENT, SESSION])(
        "returns to main when leaving Builder for %s",
        (pathname) => {
            expect(sidebarAfterRoute(builder, pathname, "a1")).toEqual({kind: "main"})
        },
    )
})

describe("sessions grouped by day", () => {
    const now = new Date(2026, 10, 19, 15, 0)
    const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString()

    it("splits rows into Today, Yesterday and Earlier and leaves out empty groups", () => {
        const rows = [at(19, 9), at(19, 0), at(18, 23), at(10, 12), null]
        const groups = groupByDay(rows, (row) => row, now)
        expect(groups.map((g) => [g.key, g.rows.length])).toEqual([
            ["today", 2],
            ["yesterday", 1],
            ["earlier", 2],
        ])
        expect(groupByDay([at(17, 8)], (row) => row, now).map((g) => g.key)).toEqual(["earlier"])
    })
})

describe("the agent switcher's target", () => {
    const base = {projectURL: "/w/w1/p/p1", pickedAgentId: "a2"}

    it("keeps the same agent page and tab", async () => {
        const target = await switchTarget({
            ...base,
            pathname: AGENT,
            query: {agent_id: "a1", view: "configuration", tab: "access"},
            latestSessionId: async () => "never",
        })
        expect(target).toBe("/w/w1/p/p1/agents/a2?view=configuration&tab=access")
        expect(
            await switchTarget({
                ...base,
                pathname: AGENT,
                query: {agent_id: "a1", view: "analytics"},
                latestSessionId: async () => "never",
            }),
        ).toBe("/w/w1/p/p1/agents/a2?view=analytics")
    })

    it("goes from the Builder's Analytics page to the picked agent's Analytics page", async () => {
        expect(
            await switchTarget({
                ...base,
                pathname: BUILDER,
                query: {view: "analytics"},
                latestSessionId: async () => "never",
            }),
        ).toBe("/w/w1/p/p1/agents/a2?view=analytics")
        // A Builder chat is not the Analytics page: the pick opens the agent's latest session.
        expect(
            await switchTarget({
                ...base,
                pathname: BUILDER,
                query: {chat: ["c1"]},
                latestSessionId: async () => "s9",
            }),
        ).toBe("/w/w1/p/p1/sessions/s9")
    })

    it("goes from a session to the picked agent's latest session, or to a new one", async () => {
        expect(
            await switchTarget({
                ...base,
                pathname: SESSION,
                query: {session_id: "s1"},
                latestSessionId: async () => "s9",
            }),
        ).toBe("/w/w1/p/p1/sessions/s9")
        expect(
            await switchTarget({
                ...base,
                pathname: SESSION,
                query: {session_id: "s1"},
                latestSessionId: async () => null,
            }),
        ).toBeNull()
    })
})

describe("the agent sidebar's session rows", () => {
    const t = ((key: string, values?: {count: number}) =>
        values ? `${key}:${values.count}` : key) as never
    const base = {
        projectURL: "/w/w1/p/p1",
        agentId: "a1",
        newSessionHref: "/w/w1/p/p1/agents/a1",
        onNewSession: () => undefined,
        sessions: [],
        total: null,
        t,
    }
    const sessionsGroup = (items: ReturnType<typeof agentSidebarItems>) => items.sessions

    it("shows the error and a Retry row after a failed first load, and Retry reads again", () => {
        const onRetry = vi.fn()
        const group = sessionsGroup(agentSidebarItems({...base, status: "error", onRetry}))
        expect(group.submenu!.map((row) => row.title)).toEqual([
            "agentSidebar.loadError",
            "agentSidebar.retry",
        ])
        group.submenu![1].onClick!({} as never)
        expect(onRetry).toHaveBeenCalledOnce()
    })

    it("lists New session first, then Configuration, Automations, Channels and Analytics, then Sessions", () => {
        const items = agentSidebarItems(base)
        expect(items.pages.map((item) => item.key)).toEqual([
            "agent-sidebar-new-session",
            "agent-sidebar-configuration",
            "agent-sidebar-automations",
            "agent-sidebar-channels",
            "agent-sidebar-analytics",
        ])
        expect(items.sessions.key).toBe("agent-sidebar-sessions")
        expect(items.sessions.alwaysOpen).toBe(true)
    })

    it("starts a session in place on a plain New session click", () => {
        const onNewSession = vi.fn()
        const preventDefault = vi.fn()
        const row = agentSidebarItems({...base, onNewSession}).pages[0]
        expect(row.link).toBe("/w/w1/p/p1/agents/a1")
        row.onClick!({preventDefault} as never)
        expect(preventDefault).toHaveBeenCalledOnce()
        expect(onNewSession).toHaveBeenCalledOnce()
    })

    it("selects New session for this agent's session that the list does not show yet", () => {
        const query = {session_id: "s1", agent: "a1"}
        expect(agentSidebarSelectedKey(query, "a1", new Set())).toBe("agent-sidebar-new-session")
        expect(agentSidebarSelectedKey(query, "a1", new Set(["s1"]))).toBe(
            "agent-sidebar-session-s1",
        )
        expect(agentSidebarSelectedKey({session_id: "s1"}, "a1", new Set())).toBe(
            "agent-sidebar-session-s1",
        )
        // A filtered or loading list cannot say the session is new.
        expect(agentSidebarSelectedKey(query, "a1", null)).toBe("agent-sidebar-session-s1")
    })

    it("links Sessions to the Sessions page and puts the host's filter control on it", () => {
        const sessionsActions = "filter control"
        const group = sessionsGroup(agentSidebarItems({...base, sessionsActions}))
        expect(group.link).toBe("/w/w1/p/p1/agents/a1?view=sessions")
        expect(group.groupAction).toBe(sessionsActions)
    })

    it("says when the filters hide every session, and leaves out the older row while filtered", () => {
        const empty = sessionsGroup(agentSidebarItems({...base, total: 0, filtered: true}))
        expect(empty.submenu!.map((row) => row.title)).toEqual(["agentSidebar.noSessionsMatch"])
        const session = {
            sessionId: "s1",
            appId: "a1",
            name: "One",
            archived: false,
            title: "One",
            activityAt: new Date().toISOString(),
            status: "idle" as const,
            parentId: null,
            running: false,
        }
        const narrowed = sessionsGroup(
            agentSidebarItems({...base, sessions: [session], total: 30, filtered: true}),
        )
        expect(narrowed.submenu!.some((row) => row.key === "agent-sidebar-older")).toBe(false)
    })

    it("shows Sessions without a number, and the older sessions row once the count loads", () => {
        const session = {
            sessionId: "s1",
            appId: "a1",
            name: "One",
            archived: false,
            title: "One",
            activityAt: new Date().toISOString(),
            status: "idle" as const,
            parentId: null,
            running: false,
        }
        const group = sessionsGroup(agentSidebarItems({...base, sessions: [session], total: 42}))
        expect(group.suffix).toBeUndefined()
        expect(group.submenu!.at(-1)!.title).toBe("agentSidebar.showOlderSessions:41")
        // The phone sheet writes the row without the count.
        const phone = sessionsGroup(
            agentSidebarItems({...base, sessions: [session], total: 42, phone: true}),
        )
        expect(phone.submenu!.at(-1)!.title).toBe("agentSidebar.showOlderSessionsShort")
    })

    it("pages on scroll and to fill the rail while more pages load, with no older row", () => {
        const session = {
            sessionId: "s1",
            appId: "a1",
            name: "One",
            archived: false,
            title: "One",
            activityAt: new Date().toISOString(),
            status: "idle" as const,
            parentId: null,
            running: false,
        }
        const onLoadMore = vi.fn()
        const group = sessionsGroup(
            agentSidebarItems({...base, sessions: [session], total: 42, onLoadMore}),
        )
        expect(group.onReachEnd).toBe(onLoadMore)
        expect(group.fillHeight).toBe(true)
        expect(group.submenu!.some((row) => row.key === "agent-sidebar-older")).toBe(false)
    })

    it("shows the agent's pinned sessions under their own heading, above the day groups", () => {
        const at = new Date().toISOString()
        const row = (sessionId: string, title: string) => ({
            sessionId,
            appId: "a1",
            name: title,
            archived: false,
            title,
            activityAt: at,
            status: "idle" as const,
            parentId: null,
            running: false,
        })
        const group = sessionsGroup(
            agentSidebarItems({
                ...base,
                sessions: [row("s2", "Recent")],
                pinned: [row("s1", "Pinned one")],
                total: 1,
            }),
        )
        expect(group.submenu!.map((item) => item.key)).toEqual([
            "agent-sidebar-pinned",
            "agent-sidebar-session-s1",
            "agent-sidebar-day-today",
            "agent-sidebar-session-s2",
        ])
        expect(group.submenu![0]).toMatchObject({title: "agentSidebar.pinned", isGroupLabel: true})
    })

    it("says under the pins when the read below them fails, with Retry", () => {
        const at = new Date().toISOString()
        const onRetryPinned = vi.fn()
        const group = sessionsGroup(
            agentSidebarItems({
                ...base,
                pinned: [
                    {
                        sessionId: "s1",
                        appId: "a1",
                        name: "Pinned one",
                        archived: false,
                        title: "Pinned one",
                        activityAt: at,
                        status: "idle" as const,
                        parentId: null,
                        running: false,
                    },
                ],
                pinnedFailed: true,
                onRetryPinned,
            }),
        )
        const keys = group.submenu!.map((item) => item.key)
        expect(keys.slice(0, 4)).toEqual([
            "agent-sidebar-pinned",
            "agent-sidebar-session-s1",
            "agent-sidebar-pinned-error",
            "agent-sidebar-pinned-retry",
        ])
        group.submenu!.find((item) => item.key === "agent-sidebar-pinned-retry")!.onClick!(
            undefined as never,
        )
        expect(onRetryPinned).toHaveBeenCalled()
    })

    it("says in the Pinned group when the pinned sessions fail to load, with Retry", () => {
        const onRetryPinned = vi.fn()
        const group = sessionsGroup(
            agentSidebarItems({...base, total: 0, pinnedFailed: true, onRetryPinned}),
        )
        expect(group.submenu!.map((item) => item.key)).toEqual([
            "agent-sidebar-pinned",
            "agent-sidebar-pinned-error",
            "agent-sidebar-pinned-retry",
        ])
        group.submenu![2].onClick?.({} as never)
        expect(onRetryPinned).toHaveBeenCalled()
    })

    it("does not say no session matches while a pinned session does", () => {
        const pinned = [
            {
                sessionId: "s1",
                appId: "a1",
                name: "P",
                archived: false,
                title: "P",
                activityAt: null,
                status: "idle" as const,
                parentId: null,
                running: false,
            },
        ]
        const group = sessionsGroup(agentSidebarItems({...base, pinned, total: 0, filtered: true}))
        expect(
            group.submenu!.some((item) => item.key === "agent-sidebar-sessions-none-match"),
        ).toBe(false)
    })

    it("does not say no session matches while the pinned read loads or after it fails", () => {
        const noneMatch = (extra: {pinsLoading?: boolean; pinnedFailed?: boolean}) =>
            sessionsGroup(
                agentSidebarItems({...base, total: 0, filtered: true, ...extra}),
            ).submenu!.some((item) => item.key === "agent-sidebar-sessions-none-match")
        expect(noneMatch({pinsLoading: true})).toBe(false)
        expect(noneMatch({pinnedFailed: true})).toBe(false)
        expect(noneMatch({})).toBe(true)
    })
})

describe("the agent sidebar's session tree", () => {
    const t = ((key: string) => key) as never
    const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString()
    const session = (sessionId: string, activityAt: string, parentId: string | null = null) => ({
        sessionId,
        appId: "a1",
        name: sessionId,
        archived: false,
        title: sessionId,
        activityAt,
        status: "idle" as const,
        parentId,
        running: false,
    })
    const sessions = [session("child", day(0), "parent"), session("parent", day(1))]
    const headingOf = (collapsed: ReadonlySet<string>) => {
        const rows = arrangeSessionTree(sessions, {
            id: (row) => row.sessionId,
            parentId: (row) => row.parentId,
            collapsed,
        })
        const items = agentSidebarItems({
            projectURL: "/w/w1/p/p1",
            agentId: "a1",
            newSessionHref: "/w/w1/p/p1/agents/a1",
            onNewSession: () => undefined,
            sessions,
            total: null,
            t,
            tree: {rows, toggle: () => undefined},
        })
        return items.sessions.submenu!.map((row) => row.key)
    }

    it("draws the sessions below a pin under it in the Pinned group, and not in the day groups", () => {
        const pinned = [session("pin", day(3))]
        const underPins = [session("kid", day(0), "pin")]
        const listed = [session("other", day(0))]
        const inPinned = new Set(["pin", "kid"])
        const rows = arrangeSessionTree([...pinned, ...underPins, ...listed], {
            id: (row) => row.sessionId,
            parentId: (row) => row.parentId,
            groupOf: (row) => (inPinned.has(row.sessionId) ? "pinned" : ""),
        })
        const items = agentSidebarItems({
            projectURL: "/w/w1/p/p1",
            agentId: "a1",
            newSessionHref: "/w/w1/p/p1/agents/a1",
            onNewSession: () => undefined,
            sessions: listed,
            pinned,
            pinnedGroupKeys: inPinned,
            total: null,
            t,
            tree: {rows, toggle: () => undefined},
        })
        expect(items.sessions.submenu!.map((row) => row.key)).toEqual([
            "agent-sidebar-pinned",
            "agent-sidebar-session-pin",
            "agent-sidebar-session-kid",
            "agent-sidebar-day-today",
            "agent-sidebar-session-other",
        ])
    })

    it("keeps a tree under its newest child's day when the parent is collapsed", () => {
        const open = headingOf(new Set())
        expect(open[0]).toBe("agent-sidebar-day-today")
        const collapsed = headingOf(new Set(["parent"]))
        expect(collapsed[0]).toBe("agent-sidebar-day-today")
        expect(collapsed).toContain("agent-sidebar-session-parent")
        expect(collapsed).not.toContain("agent-sidebar-session-child")
    })
})

describe("the switcher's agent order", () => {
    const agents = [
        {id: "a", name: "Alpha"},
        {id: "b", name: "Beta"},
        {id: "c", name: "Gamma"},
        {id: "d", name: "Delta"},
    ]

    it("puts agents with chats first, most chats first and by name on a tie, then the rest in catalog order", () => {
        const counts = new Map([
            ["c", 5],
            ["d", 2],
            ["b", 2],
        ])
        expect(orderAgentsLikeMainSidebar(agents, counts).map((agent) => agent.id)).toEqual([
            "c",
            "b",
            "d",
            "a",
        ])
    })

    it("puts the person's hand arrangement of the main sidebar's agent headings first", () => {
        const counts = new Map([
            ["c", 5],
            ["b", 2],
        ])
        expect(
            orderAgentsLikeMainSidebar(agents, counts, ["agent:d", "agent:b"]).map(
                (agent) => agent.id,
            ),
        ).toEqual(["d", "b", "c", "a"])
    })

    it("keeps catalog order until the main sidebar loads the counts", () => {
        expect(orderAgentsLikeMainSidebar(agents, new Map()).map((agent) => agent.id)).toEqual([
            "a",
            "b",
            "c",
            "d",
        ])
    })
})

describe("the slide between the main sidebar and an agent sidebar", () => {
    it("slides the agent sidebar in from the end, and the main sidebar back from the start", () => {
        expect(sidebarEnterFrom("mobile-main", "agent-sidebar:a1")).toBe("end")
        expect(sidebarEnterFrom("agent-sidebar:a1", "mobile-main")).toBe("start")
        expect(sidebarEnterFrom("builder-sidebar", "agent-sidebar:a1")).toBe("end")
    })

    it("marks a sidebar change made in the tab, so the rail slides only for those", () => {
        clearSidebarChange()
        expect(sidebarChangePending()).toBe(false)
        openAgentSidebar("a1")
        expect(sidebarChangePending()).toBe(true)
        clearSidebarChange()
        openMainSidebar()
        expect(sidebarChangePending()).toBe(true)
        clearSidebarChange()
    })

    it("does not slide on the first mount, on the same sidebar, or from one agent to another", () => {
        expect(sidebarEnterFrom(null, "agent-sidebar:a1")).toBeUndefined()
        expect(sidebarEnterFrom("mobile-main", "mobile-main")).toBeUndefined()
        expect(sidebarEnterFrom("agent-sidebar:a1", "agent-sidebar:a2")).toBeUndefined()
    })
})

describe("the agent sidebar's filters as server predicates", () => {
    const all: SidebarSessionFilters = {
        groupBy: "none",
        agentIds: [],
        status: "all",
        type: "all",
        activity: "all",
        childSessions: true,
    }
    afterEach(() => vi.useRealTimers())

    it("narrows nothing by default", () => {
        expect(agentSessionsNarrowing(all, null)).toEqual({
            flags: undefined,
            sessionIds: undefined,
            origins: undefined,
            excludeOrigins: undefined,
            activityFloor: undefined,
            excludeSessionIds: undefined,
        })
    })

    it("sends status, type and last activity through the main sidebar's mapping", () => {
        vi.useFakeTimers()
        vi.setSystemTime(Date.parse("2026-11-20T12:00:00Z"))
        expect(agentSessionsNarrowing({...all, status: "running"}, null)?.flags).toEqual({
            is_running: true,
        })
        expect(agentSessionsNarrowing({...all, status: "idle"}, [])?.flags).toEqual({
            is_alive: false,
        })
        expect(agentSessionsNarrowing({...all, type: "chat"}, null)?.excludeOrigins).toEqual([
            "trigger",
        ])
        // Child sessions stay out unless the filter shows them.
        expect(
            agentSessionsNarrowing({...all, childSessions: false}, null)?.excludeOrigins,
        ).toEqual(["calling_session"])
        expect(
            agentSessionsNarrowing({...all, type: "chat", childSessions: false}, null)
                ?.excludeOrigins,
        ).toEqual(["trigger", "calling_session"])
        expect(agentSessionsNarrowing({...all, type: "automation"}, null)?.origins).toEqual([
            "trigger",
        ])
        expect(agentSessionsNarrowing({...all, activity: "24h"}, null)?.activityFloor).toBe(
            "2026-11-19T12:00:00.000Z",
        )
    })

    it("leaves the waiting sessions out of Idle on the server, before the page limit", () => {
        expect(agentSessionsNarrowing({...all, status: "idle"}, null)).toBeNull()
        expect(
            agentSessionsNarrowing({...all, status: "idle"}, ["s2", "s1"])?.excludeSessionIds,
        ).toEqual(["s1", "s2"])
    })

    it("narrows Waiting to the sessions with a pending interaction, and waits for that list", () => {
        expect(agentSessionsNarrowing({...all, status: "waiting"}, null)).toBeNull()
        // The server takes at most 500 ids; a longer list would fail the request.
        const many = Array.from({length: 600}, (_, index) => `s${String(index).padStart(3, "0")}`)
        expect(agentSessionsNarrowing({...all, status: "waiting"}, many)?.sessionIds).toHaveLength(
            500,
        )
        expect(
            agentSessionsNarrowing({...all, status: "waiting"}, ["s1", "s2"])?.sessionIds,
        ).toEqual(["s1", "s2"])
    })
})

describe("the agent sidebar's pinned sessions as server predicates", () => {
    const pinnedRead = (sessionIds: string[]) => ({
        sessionIds,
        includeArchived: true,
        expand: ["trigger"],
    })

    it("reads the pins by id and leaves them out of the list", () => {
        expect(agentSessionsPinSplit({}, ["p2", "p1"])).toEqual({
            pinned: pinnedRead(["p1", "p2"]),
            rest: {excludeSessionIds: ["p1", "p2"]},
        })
    })

    it("changes nothing without pins", () => {
        const narrowing = {flags: {is_running: true}}
        expect(agentSessionsPinSplit(narrowing, [])).toEqual({pinned: null, rest: narrowing})
    })

    it("keeps every filter off the pins, and on the list", () => {
        const narrowing = {
            flags: {is_running: true},
            origins: ["trigger" as const],
            excludeOrigins: ["calling_session" as const],
            activityFloor: "2026-09-01T00:00:00Z",
        }
        expect(agentSessionsPinSplit(narrowing, ["p1"])).toEqual({
            pinned: pinnedRead(["p1"]),
            rest: {...narrowing, excludeSessionIds: ["p1"]},
        })
    })

    it("reads every pin under Waiting, and keeps Idle's exclusions on the list", () => {
        expect(agentSessionsPinSplit({sessionIds: ["w1", "p1"]}, ["p1", "p2"]).pinned).toEqual(
            pinnedRead(["p1", "p2"]),
        )
        expect(agentSessionsPinSplit({sessionIds: ["w1"]}, ["p1"]).pinned).toEqual(
            pinnedRead(["p1"]),
        )
        const idle = agentSessionsPinSplit({excludeSessionIds: ["w1"]}, ["p1"])
        expect(idle.pinned).toEqual(pinnedRead(["p1"]))
        expect(idle.rest).toEqual({excludeSessionIds: ["w1", "p1"]})
    })

    it("reads the pins while the waiting list loads, and holds the list back", () => {
        expect(agentSessionsPinSplit(null, ["p1"])).toEqual({
            pinned: pinnedRead(["p1"]),
            rest: null,
        })
        expect(agentSessionsPinSplit(null, [])).toEqual({pinned: null, rest: null})
    })
})

describe("a row held on screen while the agent sidebar's list reloads", () => {
    const all: SidebarSessionFilters = {
        groupBy: "none",
        agentIds: [],
        status: "all",
        type: "all",
        activity: "all",
        childSessions: true,
    }
    const row = (overrides: Partial<SessionStream> = {}): SessionStream =>
        ({
            session_id: "p",
            created_at: "2026-09-01T00:00:00Z",
            updated_at: "2026-09-01T00:00:00Z",
            flags: {is_alive: false, is_running: false},
            ...overrides,
        }) as SessionStream
    afterEach(() => vi.useRealTimers())

    it("stays under Waiting only when it is waiting", () => {
        // Waiting ids ["w"], pins ["p", "q"]: unpinning `p` must not show it under Waiting.
        const waiting = agentSessionsNarrowing({...all, status: "waiting"}, ["w"])!
        const rest = agentSessionsPinSplit(waiting, ["q"]).rest!
        expect(matchesAgentSessionsNarrowing(row({session_id: "p"}), rest)).toBe(false)
        expect(matchesAgentSessionsNarrowing(row({session_id: "w"}), rest)).toBe(true)
    })

    it("leaves Idle when it waits, and Running when it is not running", () => {
        const idle = agentSessionsNarrowing({...all, status: "idle"}, ["p"])!
        expect(matchesAgentSessionsNarrowing(row(), idle)).toBe(false)
        expect(matchesAgentSessionsNarrowing(row({session_id: "x"}), idle)).toBe(true)
        const running = agentSessionsNarrowing({...all, status: "running"}, null)!
        expect(matchesAgentSessionsNarrowing(row(), running)).toBe(false)
        expect(
            matchesAgentSessionsNarrowing(
                row({flags: {is_alive: true, is_running: true}}),
                running,
            ),
        ).toBe(true)
    })

    it("follows Type and the sub-sessions switch", () => {
        const chat = agentSessionsNarrowing({...all, type: "chat"}, null)!
        expect(matchesAgentSessionsNarrowing(row({origin: "trigger"}), chat)).toBe(false)
        expect(matchesAgentSessionsNarrowing(row(), chat)).toBe(true)
        const automation = agentSessionsNarrowing({...all, type: "automation"}, null)!
        expect(matchesAgentSessionsNarrowing(row(), automation)).toBe(false)
        expect(matchesAgentSessionsNarrowing(row({origin: "trigger"}), automation)).toBe(true)
        const noChildren = agentSessionsNarrowing({...all, childSessions: false}, null)!
        expect(matchesAgentSessionsNarrowing(row({origin: "calling_session"}), noChildren)).toBe(
            false,
        )
    })

    it("follows the Last activity window", () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date("2026-09-10T12:00:00Z"))
        const day = agentSessionsNarrowing({...all, activity: "24h"}, null)!
        expect(matchesAgentSessionsNarrowing(row(), day)).toBe(false)
        expect(matchesAgentSessionsNarrowing(row({updated_at: "2026-09-10T08:00:00Z"}), day)).toBe(
            true,
        )
    })
})

describe("the agent sidebar's older sessions with pins' trees", () => {
    const row = (id: string, parent: string | null, origin?: string) =>
        ({
            session_id: id,
            origin,
            calling_session: parent ? {id: parent} : null,
            updated_at: "2026-01-01T00:00:00Z",
        }) as unknown as SessionStream
    const t = ((key: string, values?: {count: number}) =>
        values ? `${key}:${values.count}` : key) as never
    const olderRow = (total: number | "more" | null, shown: number) =>
        agentSidebarItems({
            projectURL: "/w/w1/p/p1",
            agentId: "a1",
            newSessionHref: "/w/w1/p/p1/agents/a1",
            onNewSession: () => undefined,
            sessions: Array.from({length: shown}, (_, i) => ({
                sessionId: `s${i}`,
                appId: "a1",
                name: null,
                archived: false,
                title: `s${i}`,
                activityAt: null,
                status: "idle" as const,
                parentId: null,
                running: false,
            })),
            total,
            t,
        }).sessions.submenu!.find((item) => item.key === "agent-sidebar-older")?.title

    it("counts only the sessions the list does not show: the server's total less those under a pin", () => {
        // The server has 5: three loaded (two of them under a pin), two not loaded (one under a pin).
        const loaded = [row("k1", "pin"), row("k2", "pin"), row("plain", null)]
        const subtree = [row("k1", "pin"), row("k2", "pin"), row("k3", "pin")]
        const total = totalOutsidePins(5, loaded, subtree, {})
        expect(total).toBe(2)
        // One shown in the list, so one older session: the unloaded one not under a pin.
        expect(olderRow(total, 1)).toBe("agentSidebar.showOlderSessions:1")
    })

    it("keeps the older link when the tree has a child newer than the list total", () => {
        const total = totalOutsidePins(2, [row("plain", null)], [row("new", "pin")], {}, true)
        expect(total).toBe("more")
        expect(olderRow(total, 1)).toBe("agentSidebar.showOlderSessionsShort")
    })

    it("does not take off an unloaded child the list's filters would not return", () => {
        const subtree = [row("k1", "pin", "calling_session")]
        expect(totalOutsidePins(4, [], subtree, {excludeOrigins: ["calling_session"]})).toBe(4)
        expect(totalOutsidePins(4, [], subtree, {})).toBe(3)
        expect(totalOutsidePins(null, [], subtree, {})).toBeNull()
        // A loaded row is in the server's total already, whatever the browser-side check says.
        expect(totalOutsidePins(4, subtree, subtree, {excludeOrigins: ["calling_session"]})).toBe(3)
    })
})
