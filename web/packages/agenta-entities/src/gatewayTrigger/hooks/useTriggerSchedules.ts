import {useMemo} from "react"

import {idleReadyAtom, projectIdAtom} from "@agenta/shared/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"
import {atomWithQuery} from "jotai-tanstack-query"

import {queryTriggerSchedules} from "../api"
import type {TriggerSchedule, TriggerSchedulesResponse} from "../core/types"

// Distinct from subscription/catalog/connection keys.
export const triggerSchedulesQueryAtom = atomWithQuery<TriggerSchedulesResponse>((get) => ({
    queryKey: ["triggers", "schedules", get(projectIdAtom)],
    // Secondary (trigger count badge / section); yield to the render-critical playground queries.
    queryFn: () => queryTriggerSchedules(undefined, {lowPriority: true}),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    // Renders a collapsed-section count; stay out of the cold-load burst entirely.
    enabled: get(idleReadyAtom) && !!get(projectIdAtom),
}))

export const useTriggerSchedules = () => {
    const query = useAtomValue(triggerSchedulesQueryAtom)

    // Newest first. The /schedules/query body exposes no ordering option, so this is
    // done once here in the hook rather than per-render in consumers.
    const schedules = useMemo<TriggerSchedule[]>(
        () =>
            [...(query.data?.schedules ?? [])].sort((a, b) =>
                (b.created_at ?? "").localeCompare(a.created_at ?? ""),
            ),
        [query.data?.schedules],
    )

    return {
        schedules,
        count: query.data?.count ?? 0,
        isLoading: query.isPending,
        isFetching: query.isFetching,
        error: query.error,
        /** The read failed, and stays failed while Retry runs. */
        failed: query.isError || firstReadFailed(query),
        retrying: query.isFetching,
        refetch: query.refetch,
    }
}
