import type {SessionStream} from "@agenta/entities/session"
import {
    appWorkflowsListQueryAtom,
    builderAgentWorkflowIdAtom,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {sessionOpenTarget} from "@agenta/sessions/row"
import {pinnedSessionIdsAtom} from "@agenta/sessions/state"
import {
    pinnedSubtreeQueryOptions,
    pinnedSubtreeState,
    readAt,
    splitPinnedSubtree,
} from "@agenta/sessions/tree"
import {projectIdAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {selectAtom} from "jotai/utils"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

import {
    ACTIVITY_HOURS,
    MAIN_SESSIONS_SCOPE,
    sessionFiltersAtomFamily,
    type SessionFilters,
} from "./sessionFilters"
import {
    agentChatsQueryAtom,
    agentOfScope,
    byActivity,
    keepWithinProject,
    latestSessionsQueryAtomFamily,
    olderSessionsQueryAtomFamily,
    pinnedSessionsQueryAtom,
    sessionPagingAtomFamily,
    waitingFailedAtomFamily,
    waitingSessionIdsQueryAtom,
    type SessionPaging,
} from "./sessionQueries"
import {toSidebarSession, type SidebarSession} from "./sessionRow"

/** Sessions this browser started and the server does not list yet. The host fills it. */
export const localSidebarSessionsAtom = atom<SidebarSession[]>([])

/** The agents that still exist, with the builder; null while they load. */
const liveAgentIdsAtom = atom<ReadonlySet<string> | null>((get) => {
    const data = get(appWorkflowsListQueryAtom).data
    if (!data) return null
    const ids = new Set((data.refs ?? []).map((ref: {id: string}) => ref.id))
    const builder = get(builderAgentWorkflowIdAtom)
    if (builder) ids.add(builder)
    return ids
})

/**
 * An archived agent takes its sessions with it, except the pinned ones. What it started under a pin
 * moves up to the next session that shows.
 */
const withLiveAgent = (
    sessions: readonly SidebarSession[],
    live: ReadonlySet<string> | null,
): SidebarSession[] => {
    if (!live) return [...sessions]
    const gone = new Map<string, string | null>()
    const shown = sessions.filter((session) => {
        if (session.pinned || !session.agentId || live.has(session.agentId)) return true
        gone.set(session.sessionId, session.parentId)
        return false
    })
    if (!gone.size) return shown
    return shown.map((session) => {
        if (!session.pinned && !session.underPin) return session
        let {parentId} = session
        // The count of steps ends a loop in bad data.
        for (let step = 0; parentId && gone.has(parentId) && step < gone.size; step++)
            parentId = gone.get(parentId) ?? null
        return parentId === session.parentId ? session : {...session, parentId}
    })
}

const catalogAgentNamesAtom = atom<ReadonlyMap<string, string>>(
    (get) =>
        new Map(
            (get(appWorkflowsListQueryAtom).data?.refs ?? []).flatMap((ref) =>
                ref.name ? [[ref.id, ref.name] as const] : [],
            ),
        ),
)

/** An agent's name, from a workflow id or a revision id; null until one is known. */
export const agentNameAtomFamily = atomFamily((entityId: string) =>
    atom<string | null>((get) =>
        entityId
            ? get(workflowMolecule.selectors.artifactName(entityId)) ||
              get(catalogAgentNamesAtom).get(entityId) ||
              null
            : null,
    ),
)

/** Whether a session the server did not filter passes the filters. A pin always does. */
const passesFilters = (session: SidebarSession, filters: SessionFilters): boolean => {
    if (session.pinned) return true
    if (filters.archivedOnly || filters.type === "automation") return false
    if (filters.agentIds.length && !filters.agentIds.includes(session.agentId ?? "")) return false
    const hours = ACTIVITY_HOURS[filters.activity]
    if (hours && Date.parse(session.activityAt ?? "") < Date.now() - hours * 3_600_000) return false
    switch (filters.status) {
        case "all":
            return true
        case "running":
            return session.running
        case "waiting":
            return session.waiting
        case "idle":
            return !session.running && !session.waiting && !session.alive
    }
}

/**
 * The pinned rows in their freshest copy. The by-id read answers for the ids it asked about: one
 * it did not return is deleted. A pin it has not read yet comes from the list, so the row moves
 * to Pinned at once.
 */
export const pinnedRows = ({
    pinned,
    read,
    latest,
    older,
}: {
    pinned: ReadonlySet<string>
    read: {ids: readonly string[]; rows: readonly SessionStream[]; at: number} | null
    latest: {rows: readonly SessionStream[]; at: number}
    older: readonly SessionStream[]
}): SessionStream[] => {
    const answered = new Set(read?.ids)
    const rows = new Map<string, SessionStream>()
    const put = (source: readonly SessionStream[], allowed: (id: string) => boolean) => {
        for (const row of source)
            if (pinned.has(row.session_id) && allowed(row.session_id)) rows.set(row.session_id, row)
    }
    put(older, (id) => !answered.has(id))
    put(read?.rows ?? [], () => true)
    const newer = latest.at > (read?.at ?? 0)
    put(latest.rows, (id) => newer || !answered.has(id))
    return [...rows.values()].sort(byActivity)
}

const sameSession = (a: SidebarSession, b: SidebarSession) =>
    toKeys(a).every((key) => a[key] === b[key])
const toKeys = (session: SidebarSession) => Object.keys(session) as (keyof SidebarSession)[]

/** The objects of the last read where nothing changed, so a poll with no news draws nothing. */
const keepSame = (next: SidebarSession[], previous: SidebarSession[] = []): SidebarSession[] => {
    const before = new Map(previous.map((session) => [session.sessionId, session]))
    const kept = next.map((session) => {
        const old = before.get(session.sessionId)
        return old && sameSession(old, session) ? old : session
    })
    return kept.length === previous.length && kept.every((session, at) => session === previous[at])
        ? previous
        : kept
}

/** The pinned sessions of a list; an agent's sidebar has only that agent's. */
const pinsAtomFamily = atomFamily((scope: string) =>
    atom((get): SessionStream[] => {
        const agentId = agentOfScope(scope)
        const read = get(pinnedSessionsQueryAtom)
        const latest = get(latestSessionsQueryAtomFamily(scope))
        const rows = pinnedRows({
            pinned: new Set(get(pinnedSessionIdsAtom)),
            read: read.data && !read.isPlaceholderData ? {...read.data, at: readAt(read)} : null,
            latest: {rows: latest.data?.rows ?? [], at: readAt(latest)},
            older: get(olderSessionsQueryAtomFamily(scope)).data?.rows ?? [],
        })
        return agentId ? rows.filter((row) => sessionOpenTarget(row)?.appId === agentId) : rows
    }),
)

/** The sessions below the pins. They follow their pin past every filter, so they are read by parent. */
const pinnedSubtreeQueryAtomFamily = atomFamily((scope: string) =>
    atomWithQuery<SessionStream[]>((get) => {
        const projectId = get(projectIdAtom)
        return {
            ...pinnedSubtreeQueryOptions(
                projectId ?? "",
                get(pinsAtomFamily(scope)).map((row) => row.session_id),
                get(sessionFiltersAtomFamily(scope)).childSessions,
            ),
            placeholderData: keepWithinProject<SessionStream[]>(projectId),
        }
    }),
)

const pinnedSubtreeAtomFamily = atomFamily((scope: string) =>
    atom((get) =>
        pinnedSubtreeState(
            get(pinnedSubtreeQueryAtomFamily(scope)),
            get(sessionFiltersAtomFamily(scope)).childSessions,
        ),
    ),
)

const sessionsAtomFamily = atomFamily((scope: string) =>
    selectAtom(freshSessionsAtomFamily(scope), keepSame),
)

const freshSessionsAtomFamily = atomFamily((scope: string) =>
    atom((get): SidebarSession[] => {
        const agentId = agentOfScope(scope)
        const filters = get(sessionFiltersAtomFamily(scope))
        const marks = {
            pinned: new Set(get(pinnedSessionIdsAtom)),
            waiting: new Set(get(waitingSessionIdsQueryAtom).data ?? []),
        }
        const latestQuery = get(latestSessionsQueryAtomFamily(scope))
        const latest = latestQuery.data?.rows ?? []
        const older = get(olderSessionsQueryAtomFamily(scope)).data?.rows ?? []
        const pins = get(pinsAtomFamily(scope))
        const {subtree} = splitPinnedSubtree({
            listRows: latest,
            listAt: readAt(latestQuery),
            ...get(pinnedSubtreeAtomFamily(scope)),
            roots: pins.map((row) => row.session_id),
            pinnedIds: marks.pinned,
            agentId: agentId ?? undefined,
        })
        const local = new Map(
            get(localSidebarSessionsAtom).map((session) => [session.sessionId, session]),
        )
        const listed = new Map<string, SidebarSession>()
        const add = (rows: readonly SessionStream[], underPin = false) => {
            for (const row of rows) {
                const session = toSidebarSession(row, marks)
                if (!session || listed.has(session.sessionId)) continue
                if (agentId && session.agentId !== agentId) continue
                // The server's copy trails a turn that runs in this browser.
                const here = local.get(session.sessionId)
                listed.set(session.sessionId, {
                    ...session,
                    underPin,
                    running: session.running || Boolean(here?.running),
                    waiting: session.waiting || Boolean(here?.waiting),
                })
            }
        }
        add(pins)
        add(subtree, true)
        const unpinned = (row: SessionStream) => !marks.pinned.has(row.session_id)
        const pinCount = listed.size
        add(latest.filter(unpinned))
        add(older.filter(unpinned))
        const rows = [...listed.values()]
        const fresh = [...local.values()].filter(
            (session) =>
                !listed.has(session.sessionId) &&
                (!agentId || session.agentId === agentId) &&
                passesFilters(session, filters),
        )
        return withLiveAgent(
            [...rows.slice(0, pinCount), ...fresh, ...rows.slice(pinCount)],
            get(liveAgentIdsAtom),
        )
    }),
)

export type SessionListData =
    | {kind: "off"}
    | {kind: "loading"}
    | {kind: "failed"; retrying: boolean}
    | {
          kind: "ready"
          sessions: SidebarSession[]
          /** The ids the server lists: a local copy of one is no longer needed. */
          listedIds: ReadonlySet<string>
          paging: SessionPaging
          /** How many sessions follow the last row; null where the list does not count. */
          olderCount: number | null
          /** The pins and, while started sessions show, the ones below them. */
          pins: "ready" | "failed" | "retrying"
      }

/** Read this where no list shows (the icon rail, a hidden list): it subscribes to nothing. */
export const sessionListOffAtom = atom<SessionListData>({kind: "off"})

export const sessionListAtomFamily = atomFamily((scope: string) =>
    atom((get): SessionListData => {
        const latest = get(latestSessionsQueryAtomFamily(scope))
        if (get(waitingFailedAtomFamily(scope)))
            return {kind: "failed", retrying: get(waitingSessionIdsQueryAtom).isFetching}
        if (latest.isError && !latest.data) return {kind: "failed", retrying: latest.isFetching}
        const sessions = get(sessionsAtomFamily(scope))
        const filters = get(sessionFiltersAtomFamily(scope))
        const {subtreeAt, subtreeFailed} = get(pinnedSubtreeAtomFamily(scope))
        if (!latest.data && !sessions.length) return {kind: "loading"}
        const older = get(olderSessionsQueryAtomFamily(scope)).data?.rows ?? []
        const pinned = get(pinnedSessionsQueryAtom)
        const noPins = pinned.isError && !sessions.some((session) => session.pinned)
        const pinsBusy =
            (noPins && pinned.isFetching) ||
            (subtreeFailed && get(pinnedSubtreeQueryAtomFamily(scope)).isFetching)
        const total = latest.data?.total ?? null
        const loaded = new Set(
            [...(latest.data?.rows ?? []), ...older].map((row) => row.session_id),
        )
        // The server counts these among the older ones, but they show under their pin.
        const underPins = sessions.filter(
            (session) =>
                session.underPin &&
                !loaded.has(session.sessionId) &&
                passesFilters(session, filters),
        )
        // A tree read after the list may hold sessions the total does not count yet.
        const counted = total !== null && !(underPins.length && subtreeAt > readAt(latest))
        return {
            kind: "ready",
            sessions,
            listedIds: new Set([
                ...loaded,
                ...(pinned.data?.rows ?? []).map((row) => row.session_id),
                ...sessions.flatMap((session) => (session.underPin ? session.sessionId : [])),
            ]),
            paging: get(sessionPagingAtomFamily(scope)),
            olderCount: counted ? Math.max(0, total - loaded.size - underPins.length) : null,
            pins: noPins || subtreeFailed ? (pinsBusy ? "retrying" : "failed") : "ready",
        }
    }),
)

export const retrySessionsAtomFamily = atomFamily((scope: string) =>
    atom(null, (get) => {
        if (get(waitingFailedAtomFamily(scope))) void get(waitingSessionIdsQueryAtom).refetch()
        else void get(latestSessionsQueryAtomFamily(scope)).refetch()
    }),
)

/** Reads what failed in Pinned again: the pins, the sessions below them, or both. */
export const retryPinnedSessionsAtomFamily = atomFamily((scope: string) =>
    atom(null, (get) => {
        const pinned = get(pinnedSessionsQueryAtom)
        if (pinned.isError) void pinned.refetch()
        if (get(pinnedSubtreeAtomFamily(scope)).subtreeFailed)
            void get(pinnedSubtreeQueryAtomFamily(scope)).refetch()
    }),
)

/** How many of the latest chats each agent has: the agents' order before anyone arranges them. */
export const agentChatCountsAtom = atom<ReadonlyMap<string, number>>((get) => {
    const counts = new Map<string, number>()
    for (const row of get(agentChatsQueryAtom).data ?? []) {
        const agentId = sessionOpenTarget(row)?.appId
        if (agentId) counts.set(agentId, (counts.get(agentId) ?? 0) + 1)
    }
    return counts
})

/** The list reads on by itself up to this many rows, to give every busy agent its heading. */
const MAX_AUTO_ROWS = 200

/**
 * Whether an agent with a recent chat has no row yet. Each agent shows a few rows, so one busy
 * agent can fill the first page and leave the list too short to scroll.
 */
export const missingAgentAtom = atom((get): boolean => {
    const {groupBy, type, status, agentIds, activity, archivedOnly} = get(
        sessionFiltersAtomFamily(MAIN_SESSIONS_SCOPE),
    )
    const plain = groupBy === "agent" && type === "chat" && status === "all" && !archivedOnly
    const hours = ACTIVITY_HOURS[activity]
    if (!plain || agentIds.length || hours === null) return false
    if (
        get(sessionPagingAtomFamily(MAIN_SESSIONS_SCOPE)) !== "more" ||
        get(latestSessionsQueryAtomFamily(MAIN_SESSIONS_SCOPE)).isPlaceholderData
    )
        return false
    const sessions = get(sessionsAtomFamily(MAIN_SESSIONS_SCOPE))
    if (sessions.length >= MAX_AUTO_ROWS) return false
    const live = get(liveAgentIdsAtom)
    const shown = new Set(sessions.map((session) => session.agentId))
    const oldest = Date.now() - hours * 3_600_000
    return (get(agentChatsQueryAtom).data ?? []).some((row) => {
        const agentId = sessionOpenTarget(row)?.appId
        const recent = Date.parse(row.updated_at ?? row.created_at ?? "") >= oldest
        return Boolean(agentId && recent && !shown.has(agentId) && (!live || live.has(agentId)))
    })
})
