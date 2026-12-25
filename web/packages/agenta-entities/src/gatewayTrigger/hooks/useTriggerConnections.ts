import {useMemo} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"
import {atomWithQuery} from "jotai-tanstack-query"

import {queryTriggerConnections} from "../api"
import type {TriggerConnection, TriggerConnectionsResponse} from "../core/types"

// Full list of trigger connections (shared `gateway_connections` rows, F2).
export const triggerConnectionsQueryAtom = atomWithQuery<TriggerConnectionsResponse>((get) => ({
    queryKey: ["triggers", "connections", get(projectIdAtom)],
    queryFn: () => queryTriggerConnections(),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    enabled: !!get(projectIdAtom),
}))

export const useTriggerConnectionsQuery = () => {
    const query = useAtomValue(triggerConnectionsQueryAtom)

    const connections = useMemo<TriggerConnection[]>(
        () => query.data?.connections ?? [],
        [query.data?.connections],
    )

    return {
        connections,
        count: query.data?.count ?? 0,
        isLoading: query.isPending,
        error: query.error,
        refetch: query.refetch,
    }
}
