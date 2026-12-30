import {useEffect, useMemo, useState} from "react"

import {querySessionsFlatPage} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {useQuery} from "@tanstack/react-query"
import {atom, useAtomValue} from "jotai"

import {waitingSessionIdsQueryAtom} from "./sessionQueries"
import {toSidebarSession, type SidebarSession} from "./sessionRow"

/** The search waits this long after the last key: it is a server request. */
const DEBOUNCE_MS = 300
const NO_PINS: ReadonlySet<string> = new Set()
const waitingIdsAtom = atom((get) => get(waitingSessionIdsQueryAtom).data ?? [])

export type SessionSearch =
    /** Nothing to show yet. */
    | {kind: "loading"}
    | {kind: "failed"; retrying: boolean; onRetry: () => void}
    /** `word` is what these sessions match; `busy` while the ones for a newer word load. */
    | {kind: "ready"; sessions: SidebarSession[]; word: string; busy: boolean}

/** The latest sessions before anything is typed, then the matches; of one agent, or of all. */
export const useSessionSearch = (
    text: string,
    {agentId, limit, enabled}: {agentId?: string; limit: number; enabled: boolean},
): SessionSearch => {
    const projectId = useAtomValue(projectIdAtom)
    const field = text.trim()
    const [search, setSearch] = useState(field)
    useEffect(() => {
        const timer = setTimeout(() => setSearch(field), field ? DEBOUNCE_MS : 0)
        return () => clearTimeout(timer)
    }, [field])

    const query = useQuery({
        queryKey: ["sidebar-session-search", projectId, agentId, search, limit],
        queryFn: async ({signal}) => {
            const page = await querySessionsFlatPage({
                projectId: projectId ?? "",
                references: agentId ? [{id: agentId}] : undefined,
                search: search || undefined,
                includeArchived: false,
                limit,
                order: "descending",
                abortSignal: signal,
            })
            if (!page) throw new Error("The session search did not answer")
            return {word: search, rows: page.sessions}
        },
        enabled: Boolean(projectId) && enabled,
        // The last rows stay while the next ones load, in the same list only.
        placeholderData: (last, lastQuery) =>
            lastQuery?.queryKey[1] === projectId && lastQuery.queryKey[2] === agentId
                ? last
                : undefined,
        retry: false,
        staleTime: 30_000,
    })
    const waitingIds = useAtomValue(waitingIdsAtom)
    const sessions = useMemo(() => {
        const waiting = new Set(waitingIds)
        return (query.data?.rows ?? []).flatMap(
            (row) => toSidebarSession(row, {pinned: NO_PINS, waiting}) ?? [],
        )
    }, [query.data, waitingIds])

    if (query.isError)
        return {kind: "failed", retrying: query.isFetching, onRetry: () => void query.refetch()}
    if (!query.data) return {kind: "loading"}
    const {word} = query.data
    return {kind: "ready", sessions, word, busy: word !== field}
}
