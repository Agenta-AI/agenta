import {catalogPersister} from "@agenta/shared/api/persist"
import {firstReadFailed} from "@agenta/shared/utils"
import type {QueryKey} from "@tanstack/react-query"
import {useAtomValue} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

import {fetchTriggerEvent} from "../api"
import type {TriggerCatalogEventResponse} from "../core/types"

const DEFAULT_PROVIDER = "composio"

export const triggerEventDetailQueryFamily = atomFamily(
    ({integrationKey, eventKey}: {integrationKey: string; eventKey: string}) =>
        atomWithQuery<TriggerCatalogEventResponse>(() => ({
            queryKey: [
                "triggers",
                "catalog",
                "eventDetail",
                DEFAULT_PROVIDER,
                integrationKey,
                eventKey,
            ],
            queryFn: () => fetchTriggerEvent(DEFAULT_PROVIDER, integrationKey, eventKey),
            staleTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            enabled: !!integrationKey && !!eventKey,
            persister: catalogPersister.persisterFn<TriggerCatalogEventResponse, QueryKey>,
        })),
    (a, b) => a.integrationKey === b.integrationKey && a.eventKey === b.eventKey,
)

export const useTriggerEvent = (integrationKey: string, eventKey: string) => {
    const query = useAtomValue(triggerEventDetailQueryFamily({integrationKey, eventKey}))

    return {
        event: query.data?.event ?? null,
        // `isPending` is true for a *disabled* query (no event selected yet), so
        // gate on actual in-flight fetching to avoid a perpetual spinner.
        isLoading: query.isFetching,
        /** The read failed, and stays failed while Retry runs. */
        failed: query.isError || firstReadFailed(query),
        retrying: query.isFetching,
        refetch: query.refetch,
    }
}
