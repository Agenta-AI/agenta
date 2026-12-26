import {projectIdAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {atomWithStorage} from "jotai/utils"
import {atomFamily} from "jotai-family"

/** The main sidebar's own scope; an agent's sidebar filters under a scope of its own. */
export const MAIN_SESSIONS_SCOPE = "mobile-main"

const GROUP_BY = ["agent", "date", "status", "none"] as const
export type SessionGroupBy = (typeof GROUP_BY)[number]

export type SessionStatusFilter = "all" | "running" | "waiting" | "idle"
export type SessionActivityFilter = "all" | "24h" | "7d" | "30d"
export type SessionTypeFilter = "all" | "chat" | "automation"

export interface SessionFilters {
    groupBy: SessionGroupBy
    /** Empty: every agent. */
    agentIds: string[]
    status: SessionStatusFilter
    activity: SessionActivityFilter
    type: SessionTypeFilter
    archivedOnly: boolean
    /** Show the sessions an agent in another session started, under their parent. */
    childSessions: boolean
}

export const ACTIVITY_HOURS: Record<SessionActivityFilter, number | null> = {
    all: null,
    "24h": 24,
    "7d": 24 * 7,
    "30d": 24 * 30,
}

const MAIN_DEFAULTS: SessionFilters = {
    groupBy: "agent",
    agentIds: [],
    status: "all",
    activity: "7d",
    type: "chat",
    archivedOnly: false,
    childSessions: true,
}

/** One agent's sidebar lists its latest sessions of every kind and age, by day. */
const AGENT_DEFAULTS: SessionFilters = {
    ...MAIN_DEFAULTS,
    groupBy: "date",
    activity: "all",
    type: "all",
}

export const sessionFilterDefaults = (scope: string) =>
    scope === MAIN_SESSIONS_SCOPE ? MAIN_DEFAULTS : AGENT_DEFAULTS

const storedFiltersAtom = atomWithStorage<Record<string, Partial<SessionFilters>>>(
    "agenta:sidebar:session-filters",
    {},
)

const storageKey = (scope: string, projectId: string | null) => `${scope}:${projectId ?? ""}`

const isGroupBy = (value: unknown): value is SessionGroupBy =>
    GROUP_BY.some((known) => known === value)

/** Kept per project, so one project's agent filter never narrows another's list. */
export const sessionFiltersAtomFamily = atomFamily((scope: string) =>
    atom(
        (get): SessionFilters => {
            const defaults = sessionFilterDefaults(scope)
            const stored = get(storedFiltersAtom)[storageKey(scope, get(projectIdAtom))] ?? {}
            const merged = {...defaults, ...stored}
            return isGroupBy(merged.groupBy) ? merged : {...merged, groupBy: defaults.groupBy}
        },
        (get, set, change: Partial<SessionFilters>) => {
            const key = storageKey(scope, get(projectIdAtom))
            const all = get(storedFiltersAtom)
            set(storedFiltersAtom, {...all, [key]: {...all[key], ...change}})
        },
    ),
)

/** The filters, without the view choice (`groupBy`), which only rearranges the same rows. */
const FILTER_KEYS = [
    "type",
    "agentIds",
    "status",
    "activity",
    "archivedOnly",
    "childSessions",
] as const satisfies readonly (keyof SessionFilters)[]
export type SessionFilterKey = (typeof FILTER_KEYS)[number]

/** The filters that hide rows now. "All" hides nothing, also where it is not the default. */
export const activeSessionFilters = (
    filters: SessionFilters,
    defaults: SessionFilters,
): SessionFilterKey[] =>
    FILTER_KEYS.filter((key) => {
        const value = filters[key]
        if (Array.isArray(value)) return value.length > 0
        return value !== "all" && value !== defaults[key]
    })

export const activeSessionFiltersAtomFamily = atomFamily((scope: string) =>
    atom((get) =>
        activeSessionFilters(get(sessionFiltersAtomFamily(scope)), sessionFilterDefaults(scope)),
    ),
)

/** Every filter back to its default; "Group by" stays as the person set it. */
export const resetSessionFiltersAtomFamily = atomFamily((scope: string) =>
    atom(null, (_get, set) => {
        const {groupBy: _kept, ...filters} = sessionFilterDefaults(scope)
        set(sessionFiltersAtomFamily(scope), filters)
    }),
)

const closedGroupsStorageAtom = atomWithStorage<Record<string, string[]>>(
    "agenta:sidebar:session-groups-toggled",
    {},
)

/** The headings the person closed; every heading starts open. Writing a key flips it. */
export const closedSessionGroupsAtomFamily = atomFamily((scope: string) =>
    atom(
        (get) => get(closedGroupsStorageAtom)[storageKey(scope, get(projectIdAtom))] ?? [],
        (get, set, group: string) => {
            const key = storageKey(scope, get(projectIdAtom))
            const all = get(closedGroupsStorageAtom)
            const closed = all[key] ?? []
            const next = closed.includes(group)
                ? closed.filter((other) => other !== group)
                : [...closed, group]
            set(closedGroupsStorageAtom, {...all, [key]: next})
        },
    ),
)

/** The groups of pages the person closed; a group starts open. */
export const closedPageGroupsAtom = atomWithStorage<string[]>(
    "agenta:sidebar:page-groups-closed",
    [],
)
