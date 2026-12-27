import {useEffect, useMemo, useState} from "react"

import {querySessionsFlatPage} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {useQuery} from "@tanstack/react-query"
import {atom, useAtomValue} from "jotai"

import {waitingSessionIdsQueryAtom} from "./sessionQueries"
import {toSidebarSession, type SidebarSession} from "./sessionRow"

/** Whether the command palette is open. One palette per app. */
export const commandPaletteOpenAtom = atom(false)

const RESULTS = 8
/** The search waits this long after the last key: it is a server request. */
const DEBOUNCE_MS = 300
const NO_PINS: ReadonlySet<string> = new Set()
const NOBODY_WAITS = atom<string[]>([])
const waitingIdsAtom = atom((get) => get(waitingSessionIdsQueryAtom).data ?? [])

export type SessionSearch =
    | {kind: "loading"}
    | {kind: "failed"; retrying: boolean; onRetry: () => void}
    | {kind: "ready"; sessions: SidebarSession[]}

/** The latest sessions before anything is typed, then the matches. */
export const useSessionSearch = (
    text: string,
    {agentId = null, enabled}: {agentId?: string | null; enabled: boolean},
): SessionSearch => {
    const projectId = useAtomValue(projectIdAtom)
    const field = text.trim()
    const [search, setSearch] = useState("")
    useEffect(() => {
        const timer = setTimeout(() => setSearch(field), field ? DEBOUNCE_MS : 0)
        return () => clearTimeout(timer)
    }, [field])

    const query = useQuery({
        queryKey: ["sidebar-session-search", projectId, agentId, search],
        queryFn: async ({signal}) => {
            const page = await querySessionsFlatPage({
                projectId: projectId ?? "",
                references: agentId ? [{id: agentId}] : undefined,
                search: search || undefined,
                includeArchived: false,
                limit: RESULTS,
                order: "descending",
                abortSignal: signal,
            })
            if (!page) throw new Error("The session search did not answer")
            return page.sessions
        },
        enabled: Boolean(projectId) && enabled,
        retry: false,
        staleTime: 30_000,
    })
    const waitingIds = useAtomValue(enabled ? waitingIdsAtom : NOBODY_WAITS)
    const sessions = useMemo(() => {
        const waiting = new Set(waitingIds)
        return (query.data ?? []).flatMap(
            (row) => toSidebarSession(row, {pinned: NO_PINS, waiting}) ?? [],
        )
    }, [query.data, waitingIds])

    if (query.isError)
        return {kind: "failed", retrying: query.isFetching, onRetry: () => void query.refetch()}
    if (!query.data || field !== search) return {kind: "loading"}
    return {kind: "ready", sessions}
}
