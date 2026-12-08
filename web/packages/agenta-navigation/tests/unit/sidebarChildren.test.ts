import {createElement} from "react"

import {atom} from "jotai"
import {describe, expect, it} from "vitest"

import {
    AGENTS_SIDEBAR_KEY,
    PROMPTS_SIDEBAR_KEY,
    SIDEBAR_ENTITIES,
    SESSIONS_SIDEBAR_KEY,
    SIDEBAR_UNBOUNDED,
    defineSidebarEntity,
    livePollInterval,
    agentSessionCounts,
    localSessionRefsMatching,
    resolveChildren,
    sidebarSessionGroup,
    sidebarSessionGroupAgentId,
    withRefsByRecency,
    type SessionSidebarRef,
    type SidebarEntity,
    type SidebarSessionFilters,
    type SidebarSessionGroupBy,
    type SidebarEntityRef,
    type SidebarEntitySource,
} from "../../src"

const ref = (id: string, name: string): SidebarEntityRef => ({id, name})

const entity = (overrides: Partial<SidebarEntity> = {}): SidebarEntity => ({
    parentKey: "project-sessions-link",
    kind: "app",
    activeSourceAtom: null as unknown as SidebarEntity["activeSourceAtom"],
    getLabel: (r) => r.name ?? r.id,
    childLink: (r) => `/apps/${r.id}/playground`,
    icon: createElement("span"),
    maxItems: 14,
    ...overrides,
})

const ready = (
    refs: SidebarEntityRef[],
    extra: Partial<SidebarEntitySource> = {},
): SidebarEntitySource => ({status: "ready", refs, ...extra})

describe("resolveChildren", () => {
    it("carries the entity's tooltip onto each row", () => {
        const children = resolveChildren(
            entity({getTooltip: (r) => (r.id === "s1" ? "Arabic Poetry Scheduler" : undefined)}),
            ready([ref("s1", "Morning poem"), ref("s2", "Untitled session")]),
            "/w/w1/p/p1",
        )

        expect(children.map((child) => child.tooltip)).toEqual([
            "Arabic Poetry Scheduler",
            undefined,
        ])
    })

    // A row whose agent hasn't resolved must not fall back to repeating its own label.
    it("leaves the tooltip unset when the entity declares none", () => {
        const children = resolveChildren(entity(), ready([ref("s1", "Morning poem")]), "/w/w1/p/p1")

        expect(children[0].tooltip).toBeUndefined()
    })

    it("renders up to maxItems rows and adds Show all beyond it", () => {
        const refs = Array.from({length: 20}, (_, index) => ref(`s${index}`, `Session ${index}`))
        const children = resolveChildren(
            entity({showAllLink: (projectURL) => `${projectURL}/sessions`}),
            ready(refs),
            "/w/w1/p/p1",
        )

        expect(children).toHaveLength(15)
        expect(children.at(-1)?.title).toBe("Show all")
    })

    // Sessions renders every page it has loaded, so its cap is lifted rather than raised — and an
    // uncapped entity has nothing left over to put behind a Show all.
    it("renders every ref and no Show all when the entity is unbounded", () => {
        const refs = Array.from({length: 120}, (_, index) => ref(`s${index}`, `Session ${index}`))
        const children = resolveChildren(
            entity({
                maxItems: SIDEBAR_UNBOUNDED,
                showAllLink: (projectURL) => `${projectURL}/sessions`,
            }),
            ready(refs),
            "/w/w1/p/p1",
        )

        expect(children).toHaveLength(120)
        expect(children.some((child) => child.title === "Show all")).toBe(false)
    })
})

// `defineSidebarEntity` used to drop these silently: declared on the config type, consumed by
// `resolveChildren`, never forwarded — invisible because the tests above build a SidebarEntity by
// hand. Go through the factory so a regression fails here.
describe("defineSidebarEntity", () => {
    const built = defineSidebarEntity("main", "project-sessions-link", {
        kind: "app",
        listAtom: null as never,
        getLabel: (r: SidebarEntityRef) => r.name ?? r.id,
        childPath: (r: SidebarEntityRef) => `/apps/${r.id}/playground`,
        childMatchPaths: (r: SidebarEntityRef) => [`/apps/${r.id}`],
        getTooltip: () => "Ops Assistant",
        wrapRow: (_r, node) => createElement("span", null, node),
        getGroupKey: (r: SidebarEntityRef) => `agent:${r.id}`,
    })

    it("forwards the row seams onto the resolved entity", () => {
        expect(built.getTooltip?.(ref("s1", "Morning poem"))).toBe("Ops Assistant")
        expect(built.wrapRow).toBeTypeOf("function")
        expect(built.getGroupKey?.(ref("s1", "Morning poem"))).toBe("agent:s1")
        expect(built.childMatchLinks?.(ref("s1", "Morning poem"), "/w/w1/p/p1")).toEqual([
            "/w/w1/p/p1/apps/s1",
        ])
    })
})

describe("resolveChildren grouping", () => {
    const grouped = entity({getGroupKey: (r) => (r.id === "s1" ? "pinned" : "agent:a1")})
    const groups = [
        {key: "pinned", label: "Pinned"},
        {key: "agent:a1", label: "Ops Assistant"},
    ]
    const refs = [ref("s1", "Morning poem"), ref("s2", "Daily update"), ref("s3", "Docs audit")]

    it("interleaves a heading before each group's rows", () => {
        const children = resolveChildren(grouped, ready(refs, {groups}), "/w/w1/p/p1")

        expect(children.map((child) => [child.title, Boolean(child.isGroupLabel)])).toEqual([
            ["Pinned", true],
            ["Morning poem", false],
            ["Ops Assistant", true],
            ["Daily update", false],
            ["Docs audit", false],
        ])
    })

    // The "Group by: None" regression: the source emitted only the groups it wanted headings for,
    // and every row whose key was left out silently vanished — the rail showed pins and nothing
    // else. An entity that groups must either declare a group for every row it renders, or
    // declare none and fall through to the flat list.
    it("renders every row flat when the source declares no groups", () => {
        const children = resolveChildren(grouped, ready(refs, {groups: []}), "/w/w1/p/p1")

        expect(children.map((child) => child.title)).toEqual([
            "Morning poem",
            "Daily update",
            "Docs audit",
        ])
        expect(children.some((child) => child.isGroupLabel)).toBe(false)
    })

    const reorder = {
        groupZone: "agents",
        rowZone: (key: string) => (key.startsWith("agent:") ? `sessions:${key}` : undefined),
    }

    it("marks headings and their rows with the zone they arrange in", () => {
        const children = resolveChildren(grouped, ready(refs, {groups, reorder}), "/w/w1/p/p1")

        expect(children.map((child) => [child.title, child.dragItem?.zone])).toEqual([
            ["Pinned", "agents"],
            // Pinned rows have no row zone: pin order is its own concept.
            ["Morning poem", undefined],
            ["Ops Assistant", "agents"],
            ["Daily update", "sessions:agent:a1"],
            ["Docs audit", "sessions:agent:a1"],
        ])
    })

    it("leaves a heading that resolves to no id undraggable", () => {
        const opted = {
            ...reorder,
            groupId: (key: string) => (key.startsWith("agent:") ? key.slice(6) : undefined),
        }
        const children = resolveChildren(
            grouped,
            ready(refs, {groups, reorder: opted}),
            "/w/w1/p/p1",
        )

        const pinnedHeading = children.find((child) => child.title === "Pinned")
        const agentHeading = children.find((child) => child.title === "Ops Assistant")
        expect(pinnedHeading?.dragItem).toBeUndefined()
        expect(agentHeading?.dragItem?.id).toBe("a1")
    })

    it("marks nothing when the source offers no zones", () => {
        const children = resolveChildren(grouped, ready(refs, {groups}), "/w/w1/p/p1")

        expect(children.every((child) => child.dragItem === undefined)).toBe(true)
    })

    it("marks no rows under a collapsed heading, since none are rendered", () => {
        const children = resolveChildren(
            grouped,
            ready(refs, {groups, reorder, collapsedKeys: ["agent:a1"]}),
            "/w/w1/p/p1",
        )

        expect(children.map((child) => child.title)).toEqual([
            "Pinned",
            "Morning poem",
            "Ops Assistant",
        ])
    })

    it("arranges an ungrouped entity's rows in the entity's own zone", () => {
        const flat = {...entity({}), dragZone: "agents"}
        const children = resolveChildren(flat, ready(refs), "/w/w1/p/p1")

        expect(children.map((child) => child.dragItem?.zone)).toEqual([
            "agents",
            "agents",
            "agents",
        ])
        expect(children[0].dragItem?.kind).toBe("row")
    })

    it("drops rows whose group the source never declared", () => {
        const children = resolveChildren(
            grouped,
            ready(refs, {groups: [{key: "pinned", label: "Pinned"}]}),
            "/w/w1/p/p1",
        )

        expect(children.map((child) => child.title)).toEqual(["Pinned", "Morning poem"])
    })

    it("keeps a collapsed group's heading but drops its rows", () => {
        const children = resolveChildren(
            grouped,
            ready(refs, {groups, collapsedKeys: ["agent:a1"]}),
            "/w/w1/p/p1",
        )

        expect(children.map((child) => child.title)).toEqual([
            "Pinned",
            "Morning poem",
            "Ops Assistant",
        ])
        expect(children.at(-1)?.isCollapsed).toBe(true)
    })

    // The cap is every entity's contract; a grouped list must not quietly render more.
    it("caps rows before grouping and drops headings left with none", () => {
        const many = Array.from({length: 20}, (_, i) => ref(`s${i}`, `Session ${i}`))
        const children = resolveChildren(
            entity({maxItems: 2, getGroupKey: (r) => (r.id === "s0" ? "pinned" : "agent:a1")}),
            ready(many, {groups: [...groups, {key: "agent:a2", label: "Release Bot"}]}),
            "/w/w1/p/p1",
        )

        expect(children.filter((child) => !child.isGroupLabel)).toHaveLength(2)
        expect(children.map((child) => child.title)).not.toContain("Release Bot")
    })

    it("prefers the source's empty label over the entity's", () => {
        const children = resolveChildren(
            entity({emptyLabel: "No sessions"}),
            ready([], {emptyLabel: "No sessions match these filters"}),
            "/w/w1/p/p1",
        )

        expect(children.map((child) => child.title)).toEqual(["No sessions match these filters"])
    })

    // Prompts and Agents share this resolver and set none of the new seams.
    it("leaves an ungrouped entity's children untouched", () => {
        const children = resolveChildren(entity(), ready(refs), "/w/w1/p/p1")

        expect(children.every((child) => !child.isGroupLabel)).toBe(true)
        expect(children.every((child) => child.wrapRow === undefined)).toBe(true)
        expect(children.map((child) => child.title)).toEqual([
            "Morning poem",
            "Daily update",
            "Docs audit",
        ])
    })
})

// The bucket is stamped onto the ROW upstream (an entity's getGroupKey closure is not reactive,
// so a groupBy change would not re-bucket). A silent regression here collapses every row into one
// heading — which is exactly what shipped once.
describe("sidebarSessionGroup", () => {
    // LOCAL noon, not UTC: the date buckets are local calendar days, so a UTC anchor would put
    // "today" on a different date for runners far enough east or west.
    const NOW = new Date(2026, 7, 21, 12, 0, 0).getTime()
    const row = (over: Partial<SessionSidebarRef> = {}): SessionSidebarRef => ({
        id: "s1",
        sessionId: "s1",
        appId: "a1",
        agentId: "a1",
        agentName: "Ops Assistant",
        pinned: false,
        alive: false,
        running: false,
        isAutomation: false,
        archived: false,
        ...over,
    })

    it("buckets by the owning agent's name", () => {
        expect(sidebarSessionGroup(row(), "agent", NOW)).toMatchObject({
            key: "agent:a1",
            label: "Ops Assistant",
        })
    })

    it("falls back to a readable label when the agent name resolves empty", () => {
        expect(sidebarSessionGroup(row({agentName: "  "}), "agent", NOW).label).toBe("Agent")
    })

    it("labels a session with no agent yet", () => {
        expect(sidebarSessionGroup(row({agentId: null}), "agent", NOW)).toMatchObject({
            key: "agent:none",
            label: "No agent yet",
        })
    })

    // "Pinned first" was retired: pins lead under every grouping, so it grouped by nothing. A
    // stored value from before that is not a grouping the menu can show OR the grouper knows.
    it("puts pins in their own heading whichever grouping is active", () => {
        for (const groupBy of ["none", "agent", "date", "status", "pinned"] as const) {
            expect(sidebarSessionGroup(row({pinned: true}), groupBy, NOW)).toMatchObject({
                key: "pinned",
                label: "Pinned",
            })
        }
    })

    // Local-noon timestamps: a midnight-adjacent one would land on a different calendar day
    // depending on the runner's timezone, and the bucket is a LOCAL day by design.
    const noon = (year: number, month: number, day: number) =>
        new Date(year, month - 1, day, 12, 0, 0).toISOString()

    it("names each day by its date, keeping words only for today and yesterday", () => {
        const at = (iso: string) => sidebarSessionGroup(row({activityAt: iso}), "date", NOW).label
        expect(at(noon(2026, 8, 21))).toBe("Today")
        expect(at(noon(2026, 8, 20))).toBe("Yesterday")
        expect(at(noon(2026, 8, 17))).toBe("Aug 17")
        expect(at(noon(2026, 7, 1))).toBe("Jul 1")
        // Past years say so; this is the only place the year earns its space.
        expect(at(noon(2025, 12, 24))).toBe("Dec 24, 2025")
        expect(sidebarSessionGroup(row(), "date", NOW).label).toBe("No activity")
    })

    it("keeps the same date in different years apart", () => {
        const key = (iso: string) => sidebarSessionGroup(row({activityAt: iso}), "date", NOW).key
        expect(key(noon(2026, 3, 4))).not.toBe(key(noon(2025, 3, 4)))
    })

    it("buckets by liveness, with a gate ranked above it", () => {
        const label = (over: Partial<SessionSidebarRef>) =>
            sidebarSessionGroup(row(over), "status", NOW).label
        expect(label({running: true})).toBe("Running")
        // A gate outranks liveness: an alive-and-waiting row is Awaiting, not Live.
        expect(label({waiting: true, alive: true})).toBe("Awaiting input")
        expect(label({waiting: true})).toBe("Awaiting input")
        expect(label({alive: true})).toBe("Live")
        expect(label({})).toBe("Idle")
    })

    it("ranks the status buckets Running, Awaiting, Live, Idle", () => {
        const rank = (over: Partial<SessionSidebarRef>) =>
            sidebarSessionGroup(row(over), "status", NOW).rank
        expect(rank({running: true})).toBeLessThan(rank({waiting: true}))
        expect(rank({waiting: true})).toBeLessThan(rank({alive: true}))
        expect(rank({alive: true})).toBeLessThan(rank({}))
    })

    it("puts every unpinned row under Recent when nothing groups them", () => {
        expect(sidebarSessionGroup(row(), "none", NOW)).toMatchObject({
            key: "recent",
            label: "Recent",
        })
    })

    // The headings are sorted on this rank. Working in a session reorders the ROWS, and used to
    // reorder the sections with them, because the headings followed the rows' own order.
    describe("rank", () => {
        const rank = (over: Partial<SessionSidebarRef>, groupBy: SidebarSessionGroupBy) =>
            sidebarSessionGroup(row(over), groupBy, NOW).rank

        it("sorts pins below everything, under every grouping", () => {
            for (const groupBy of ["none", "agent", "date", "status"] as const) {
                expect(rank({pinned: true}, groupBy)).toBeLessThan(rank({}, groupBy))
            }
        })

        it("sorts the newest day first and no-activity last", () => {
            const at = (iso?: string) => rank({activityAt: iso}, "date")
            expect(at(noon(2026, 8, 21))).toBeLessThan(at(noon(2026, 8, 20)))
            expect(at(noon(2026, 8, 20))).toBeLessThan(at(noon(2025, 12, 24)))
            expect(at()).toBeGreaterThan(at(noon(2026, 8, 21)))
        })

        // Agents tie on rank and are separated by name; only the unassigned heading is pushed past.
        it("sorts named agents together, ahead of No agent yet", () => {
            expect(rank({agentId: "a2"}, "agent")).toBe(rank({agentId: "a1"}, "agent"))
            expect(rank({agentId: "a1"}, "agent")).toBeLessThan(rank({agentId: null}, "agent"))
        })
    })
})

// An ordering regression is silent — the list still renders, just wrong — so the rules that make
// it predictable (newest first, unranked last, ties untouched) are pinned here.
describe("withRefsByRecency", () => {
    const source = (ids: string[]): SidebarEntitySource => ({
        status: "ready",
        refs: ids.map((id) => ({id, name: id})),
    })
    const order = (result: SidebarEntitySource) => result.refs.map((entry) => entry.id)

    it("puts the most recently used first", () => {
        const ranks: Record<string, number> = {a: 10, b: 30, c: 20}
        expect(order(withRefsByRecency(source(["a", "b", "c"]), (r) => ranks[r.id]))).toEqual([
            "b",
            "c",
            "a",
        ])
    })

    it("keeps unranked rows in their own order, behind every ranked one", () => {
        const ranks: Record<string, number> = {b: 5}
        expect(order(withRefsByRecency(source(["a", "b", "c", "d"]), (r) => ranks[r.id]))).toEqual([
            "b",
            "a",
            "c",
            "d",
        ])
    })

    it("is stable across equal ranks", () => {
        expect(order(withRefsByRecency(source(["a", "b", "c"]), () => 7))).toEqual(["a", "b", "c"])
    })

    // Identity matters: the nav items memo keys on the source, so a re-sort that changed nothing
    // would rebuild the whole rail.
    it("returns the SAME source when the order already holds", () => {
        const input = source(["a", "b"])
        const ranks: Record<string, number> = {a: 2, b: 1}
        expect(withRefsByRecency(input, (r) => ranks[r.id])).toBe(input)
    })

    it("leaves a source that is not ready alone", () => {
        const loading: SidebarEntitySource = {status: "loading", refs: []}
        expect(withRefsByRecency(loading, () => 1)).toBe(loading)
    })
})

// The rail's filters are server predicates, and a host-contributed row never went through the
// query — so each one has to be re-applied here or the row survives a filter that hid its peers.
describe("localSessionRefsMatching", () => {
    const local = (over: Partial<SessionSidebarRef> = {}): SessionSidebarRef => ({
        id: over.id ?? "local",
        sessionId: over.id ?? "local",
        appId: "a1",
        agentId: "a1",
        pinned: false,
        alive: false,
        running: false,
        isAutomation: false,
        archived: false,
        ...over,
    })

    const filters = (over: Partial<SidebarSessionFilters> = {}): SidebarSessionFilters => ({
        groupBy: "none",
        agentIds: [],
        status: "all",
        activity: "7d",
        type: "chat",
        childSessions: false,
        ...over,
    })

    const ids = (rows: SessionSidebarRef[]) => rows.map((row) => row.id)
    const NONE: ReadonlySet<string> = new Set()

    it("keeps every row when nothing is filtered", () => {
        expect(ids(localSessionRefsMatching([local()], filters(), NONE))).toEqual(["local"])
    })

    // A client-created chat is never a trigger run, so Automation must not list one.
    it("drops every local row under Automation", () => {
        expect(localSessionRefsMatching([local()], filters({type: "automation"}), NONE)).toEqual([])
    })

    it("keeps local rows when both types are listed", () => {
        expect(ids(localSessionRefsMatching([local()], filters({type: "all"}), NONE))).toEqual([
            "local",
        ])
    })

    it("drops a row belonging to an agent the filter excludes", () => {
        const rows = [local({id: "mine"}), local({id: "theirs", agentId: "a2"})]

        expect(ids(localSessionRefsMatching(rows, filters({agentIds: ["a1"]}), NONE))).toEqual([
            "mine",
        ])
    })

    it("applies the liveness facet", () => {
        const running = local({id: "running", running: true})
        const idle = local({id: "idle"})
        const rows = [running, idle]

        expect(ids(localSessionRefsMatching(rows, filters({status: "running"}), NONE))).toEqual([
            "running",
        ])
        expect(ids(localSessionRefsMatching(rows, filters({status: "idle"}), NONE))).toEqual([
            "idle",
        ])
    })

    // The host knows a gate is open before the interactions query has a row for it.
    it("honours a gate the row reports itself", () => {
        const rows = [local({id: "gated", waiting: true})]

        expect(ids(localSessionRefsMatching(rows, filters({status: "waiting"}), NONE))).toEqual([
            "gated",
        ])
        expect(localSessionRefsMatching(rows, filters({status: "idle"}), NONE)).toEqual([])
    })

    // A gate ranks above liveness, the same rule the server rows follow.
    it("counts a gated row as awaiting input, not idle", () => {
        const rows = [local({id: "gated"})]
        const gated: ReadonlySet<string> = new Set(["gated"])

        expect(ids(localSessionRefsMatching(rows, filters({status: "waiting"}), gated))).toEqual([
            "gated",
        ])
        expect(localSessionRefsMatching(rows, filters({status: "idle"}), gated)).toEqual([])
    })
})

// The baseline discovers runs started by another client.
describe("livePollInterval", () => {
    // Only `flags` is read; the rest of a SessionStream is irrelevant here.
    const rows = (...flags: {is_alive?: boolean; is_running?: boolean}[]) =>
        flags.map((f) => ({session_id: "s1", flags: f})) as Parameters<typeof livePollInterval>[0] &
            object[]

    it("polls fast only while a session is RUNNING", () => {
        expect(livePollInterval(rows({is_alive: true, is_running: true}))).toBe(15_000)
        expect(livePollInterval(rows({}, {is_running: true}))).toBe(15_000)
    })

    // Warm but idle sessions use the slow cadence.
    it("drops to the slow baseline for a session that is alive but not running", () => {
        expect(livePollInterval(rows({is_alive: true}))).toBe(60_000)
    })

    it("keeps a slow baseline when every row looks idle", () => {
        expect(livePollInterval(rows({}))).toBe(60_000)
        expect(livePollInterval([])).toBe(60_000)
        expect(livePollInterval(null)).toBe(60_000)
    })
})

// The seam the Agents group is ordered through: ranks live in an atom the entity names, so the
// registry can reorder any catalog without knowing what it holds.
describe("defineSidebarEntity ranksAtom", () => {
    const listAtom = atom({data: [], isPending: false, isError: false, error: null})
    const config = {
        kind: "app" as const,
        listAtom,
        getLabel: (r: SidebarEntityRef) => r.name ?? r.id,
        childPath: (r: SidebarEntityRef) => `/apps/${r.id}`,
    }

    it("carries the ranks atom onto the resolved entity", () => {
        const ranks = atom<ReadonlyMap<string, number>>(new Map([["a1", 10]]))

        expect(defineSidebarEntity("main", "agents", {...config, ranksAtom: ranks}).ranksAtom).toBe(
            ranks,
        )
    })

    it("leaves it undefined for an entity that does not rank", () => {
        expect(defineSidebarEntity("main", "prompts", config).ranksAtom).toBeUndefined()
    })
})

// Agents rank by session COUNT off an unfiltered, frozen query, so a filter cannot reorder them
// and the order barely moves session to session.
describe("agentSessionCounts", () => {
    const row = (id: string, agent: string) =>
        ({
            session_id: id,
            references: [{id: agent, key: "workflow"}],
        }) as unknown as Parameters<typeof agentSessionCounts>[0][number]

    // Real UUIDs: `sessionOpenTarget` rejects a non-UUID reference id.
    const A1 = "01a03ed2-c322-7493-b2a2-29b8ae273530"
    const A2 = "01a03ed2-c322-7493-b2a2-29b8ae273531"

    it("counts each agent's sessions", () => {
        const counts = agentSessionCounts([row("s1", A1), row("s2", A2), row("s3", A1)])

        expect(counts.get(A1)).toBe(2)
        expect(counts.get(A2)).toBe(1)
        expect(counts.size).toBe(2)
    })

    it("ignores a row that names no agent", () => {
        const orphan = {session_id: "x", references: []} as unknown as Parameters<
            typeof agentSessionCounts
        >[0][number]

        expect(agentSessionCounts([orphan]).size).toBe(0)
    })
})

// The registry is the single source for where a row opens, so assert the destinations here.
describe("registered entity destinations", () => {
    const workflow = ref("01a03ed2-c322-7493-b2a2-29b8ae273530", "Ops Assistant")

    it("registers no list under Agents — the rail draws it as a plain row", () => {
        expect(SIDEBAR_ENTITIES[AGENTS_SIDEBAR_KEY]).toBeUndefined()
    })

    it("still opens a prompt on the playground", () => {
        expect(SIDEBAR_ENTITIES[PROMPTS_SIDEBAR_KEY].childLink(workflow, "/w/w1/p/p1")).toBe(
            "/w/w1/p/p1/apps/01a03ed2-c322-7493-b2a2-29b8ae273530/playground",
        )
    })
})

// The "+" on an agent heading: it starts a session with THAT agent, and no other heading gets one.
describe("sidebarSessionGroupAgentId", () => {
    it("names the agent behind an agent heading under agent grouping", () => {
        expect(sidebarSessionGroupAgentId("agent:a1", "agent")).toBe("a1")
    })

    it("gives Pinned and No-agent-yet nothing under agent grouping", () => {
        expect(sidebarSessionGroupAgentId("pinned", "agent")).toBeUndefined()
        expect(sidebarSessionGroupAgentId("agent:none", "agent")).toBeUndefined()
    })

    it("gives nothing under every other grouping, whatever the key says", () => {
        for (const groupBy of ["none", "date", "status"] as const) {
            expect(sidebarSessionGroupAgentId("agent:a1", groupBy)).toBeUndefined()
            expect(sidebarSessionGroupAgentId("status:live", groupBy)).toBeUndefined()
            expect(sidebarSessionGroupAgentId("recent", groupBy)).toBeUndefined()
        }
    })
})

describe("heading add (+)", () => {
    const agentGroup = {key: "agent:a1", label: "Demo shoot", agentId: "a1"}
    const clicks: string[] = []
    // A host's seam, the way the mobile rail writes it: an agent heading gets one, no other does.
    const withAdd = defineSidebarEntity("m", "project-sessions-link", {
        kind: "app",
        listAtom: null as never,
        getLabel: (r: SidebarEntityRef) => r.name ?? r.id,
        childPath: (r: SidebarEntityRef) => `/sessions/${r.id}`,
        groupAdd: (group, projectURL) =>
            group.agentId
                ? {
                      link: `${projectURL}/agents/${group.agentId}`,
                      label: `New session with ${group.label}`,
                      onClick: () => clicks.push(`${projectURL}:${group.agentId}`),
                  }
                : undefined,
    })

    it("forwards the seam onto the resolved entity, project URL and all", () => {
        const add = withAdd.groupAddLink?.(agentGroup, "/w/w1/p/p1")

        expect(add?.link).toBe("/w/w1/p/p1/agents/a1")
        expect(add?.label).toBe("New session with Demo shoot")
        add?.onClick?.({} as never)
        expect(clicks).toEqual(["/w/w1/p/p1:a1"])
    })

    it("gives a heading that is not an agent no add at all", () => {
        expect(
            withAdd.groupAddLink?.({key: "pinned", label: "Pinned"}, "/w/w1/p/p1"),
        ).toBeUndefined()
        expect(
            withAdd.groupAddLink?.({key: "agent:none", label: "No agent yet"}, "/w/w1/p/p1"),
        ).toBeUndefined()
    })

    it("puts the add on the agent heading and on no other row", () => {
        const grouped = entity({
            getGroupKey: (r) => (r.id === "s1" ? "pinned" : "agent:a1"),
            groupAddLink: withAdd.groupAddLink,
        })
        const refs = [ref("s1", "Morning poem"), ref("s2", "Daily update")]
        const groups = [{key: "pinned", label: "Pinned"}, agentGroup]

        const children = resolveChildren(grouped, ready(refs, {groups}), "/w/w1/p/p1")

        expect(children.map((child) => [child.title, child.groupAdd?.link])).toEqual([
            ["Pinned", undefined],
            ["Morning poem", undefined],
            ["Demo shoot", "/w/w1/p/p1/agents/a1"],
            ["Daily update", undefined],
        ])
    })

    it("keeps the add on a collapsed agent heading, so you can start a session without unfolding", () => {
        const grouped = entity({getGroupKey: () => "agent:a1", groupAddLink: withAdd.groupAddLink})

        const children = resolveChildren(
            grouped,
            ready([ref("s2", "Daily update")], {groups: [agentGroup], collapsedKeys: ["agent:a1"]}),
            "/w/w1/p/p1",
        )

        expect(children).toHaveLength(1)
        expect(children[0].groupAdd?.link).toBe("/w/w1/p/p1/agents/a1")
    })

    // The desktop rail registers no seam: its headings stay bare, whatever the grouping says.
    it("gives an entity without the seam no add on any heading", () => {
        expect(SIDEBAR_ENTITIES[SESSIONS_SIDEBAR_KEY].groupAddLink).toBeUndefined()

        const children = resolveChildren(
            entity({getGroupKey: () => "agent:a1"}),
            ready([ref("s2", "Daily update")], {groups: [agentGroup]}),
            "/w/w1/p/p1",
        )

        expect(children[0].groupAdd).toBeUndefined()
    })
})

describe("heading label override", () => {
    const groups = [
        {key: "pinned", label: "Pinned"},
        {key: "agent:a1", label: "Demo shoot", agentId: "a1"},
    ]
    const refs = [ref("s1", "Morning poem"), ref("s2", "Daily update")]
    const getGroupKey = (r: SidebarEntityRef) => (r.id === "s1" ? "pinned" : "agent:a1")

    it("shows the app's text for a heading it names, and the label for the rest (#8990)", () => {
        const translated = defineSidebarEntity("m", "project-sessions-link", {
            kind: "app",
            listAtom: null as never,
            getLabel: (r: SidebarEntityRef) => r.name ?? r.id,
            childPath: (r: SidebarEntityRef) => `/sessions/${r.id}`,
            getGroupKey,
            groupLabel: (group) => (group.key === "pinned" ? "Angeheftet" : group.label),
        })

        const children = resolveChildren(translated, ready(refs, {groups}), "/w/w1/p/p1")

        expect(children.filter((child) => child.isGroupLabel).map((child) => child.title)).toEqual([
            "Angeheftet",
            "Demo shoot",
        ])
    })

    it("falls back to the group's own label when the entity names none", () => {
        const children = resolveChildren(entity({getGroupKey}), ready(refs, {groups}), "/w/w1/p/p1")

        expect(children.filter((child) => child.isGroupLabel).map((child) => child.title)).toEqual([
            "Pinned",
            "Demo shoot",
        ])
    })
})

describe("heading open button and per-heading cap", () => {
    const agentGroup = {key: "agent:a1", label: "Demo shoot", agentId: "a1"}
    const opened: string[] = []
    const withOpen = defineSidebarEntity("m", "project-sessions-link", {
        kind: "app",
        listAtom: null as never,
        getLabel: (r: SidebarEntityRef) => r.name ?? r.id,
        childPath: (r: SidebarEntityRef) => `/sessions/${r.id}`,
        groupEnter: (group, projectURL) =>
            group.agentId
                ? {
                      label: `Open ${group.label}`,
                      icon: null,
                      onClick: () => opened.push(`${projectURL} ${group.agentId}`),
                  }
                : undefined,
        groupMaxItems: (group) => (group.agentId ? 2 : undefined),
    })
    const grouped = entity({
        getGroupKey: (r) => (r.id.startsWith("p") ? "pinned" : "agent:a1"),
        groupEnter: withOpen.groupEnter,
        groupMaxItems: withOpen.groupMaxItems,
    })
    const refs = [
        ref("p1", "Pinned one"),
        ref("p2", "Pinned two"),
        ref("p3", "Pinned three"),
        ref("s1", "Newest"),
        ref("s2", "Second"),
        ref("s3", "Third"),
    ]
    const groups = [{key: "pinned", label: "Pinned"}, agentGroup]

    it("puts the open button on the agent heading only, and it runs the host's click with the project URL", () => {
        const children = resolveChildren(grouped, ready(refs, {groups}), "/w/w1/p/p1")
        const headings = children.filter((child) => child.isGroupLabel)

        expect(headings.map((h) => [h.title, h.groupEnter?.label])).toEqual([
            ["Pinned", undefined],
            ["Demo shoot", "Open Demo shoot"],
        ])
        headings[1].groupEnter?.onClick()
        expect(opened).toEqual(["/w/w1/p/p1 a1"])
    })

    it("caps the rows of a heading that has a cap, and keeps every row of one that has none", () => {
        const children = resolveChildren(grouped, ready(refs, {groups}), "/w/w1/p/p1")

        expect(children.map((child) => child.title)).toEqual([
            "Pinned",
            "Pinned one",
            "Pinned two",
            "Pinned three",
            "Demo shoot",
            "Newest",
            "Second",
        ])
    })
})
