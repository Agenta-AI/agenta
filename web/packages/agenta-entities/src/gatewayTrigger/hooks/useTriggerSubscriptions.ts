import {useMemo} from "react"

import {idleReadyAtom, projectIdAtom} from "@agenta/shared/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

import {queryTriggerSubscriptions} from "../api"
import type {TriggerSubscription, TriggerSubscriptionsResponse} from "../core/types"

// Distinct from the catalog/connection keys (["triggers", "catalog"|"connections"]).
export const triggerSubscriptionsQueryAtom = atomWithQuery<TriggerSubscriptionsResponse>((get) => ({
    queryKey: ["triggers", "subscriptions", get(projectIdAtom)],
    // Secondary (trigger count badge / section); yield to the render-critical playground queries.
    queryFn: () => queryTriggerSubscriptions(undefined, {lowPriority: true}),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    // Renders a collapsed-section count; stay out of the cold-load burst entirely.
    enabled: get(idleReadyAtom) && !!get(projectIdAtom),
}))

export const useTriggerSubscriptions = () => {
    const query = useAtomValue(triggerSubscriptionsQueryAtom)

    // Test subscriptions are transient (the /test endpoint tears them down); hide
    // any that linger so the list only shows production subscriptions.
    const subscriptions = useMemo<TriggerSubscription[]>(
        () => (query.data?.subscriptions ?? []).filter((s) => !s.flags?.is_test),
        [query.data?.subscriptions],
    )

    return {
        subscriptions,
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

// Subscriptions scoped to a single connection.
export const triggerConnectionSubscriptionsAtomFamily = atomFamily((connectionId: string) =>
    atomWithQuery<TriggerSubscriptionsResponse>(() => ({
        queryKey: ["triggers", "subscriptions", "connection", connectionId],
        queryFn: () => queryTriggerSubscriptions({connection_id: connectionId}),
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        enabled: !!connectionId,
    })),
)

export const useTriggerConnectionSubscriptions = (connectionId: string) => {
    const query = useAtomValue(triggerConnectionSubscriptionsAtomFamily(connectionId))

    const subscriptions = useMemo<TriggerSubscription[]>(
        () => query.data?.subscriptions ?? [],
        [query.data?.subscriptions],
    )

    return {
        subscriptions,
        count: query.data?.count ?? 0,
        isLoading: query.isPending,
        error: query.error,
        /** The read failed, and stays failed while Retry runs. */
        failed: query.isError || firstReadFailed(query),
        retrying: query.isFetching,
    }
}
