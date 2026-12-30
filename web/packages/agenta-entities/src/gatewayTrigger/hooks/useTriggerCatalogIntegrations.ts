import {useMemo} from "react"

import {catalogPersister} from "@agenta/shared/api/persist"
import type {QueryKey, QueryPersister} from "@tanstack/react-query"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {atomWithInfiniteQuery} from "jotai-tanstack-query"

import {useCatalogPages} from "../../shared/useCatalogPages"
import {fetchTriggerIntegrations} from "../api"
import type {TriggerCatalogIntegration, TriggerCatalogIntegrationsResponse} from "../core/types"

const DEFAULT_PROVIDER = "composio"
const CHUNK_SIZE = 30

// Server-side search atom — set by the drawer, drives the query.
export const triggerIntegrationsSearchAtom = atom("")

export const triggerCatalogIntegrationsInfiniteAtom =
    atomWithInfiniteQuery<TriggerCatalogIntegrationsResponse>((get) => {
        const search = get(triggerIntegrationsSearchAtom)

        return {
            queryKey: ["triggers", "catalog", "integrations", DEFAULT_PROVIDER, search],
            queryFn: async ({pageParam}) =>
                fetchTriggerIntegrations(DEFAULT_PROVIDER, {
                    search: search.length >= 3 ? search : undefined,
                    limit: CHUNK_SIZE,
                    cursor: (pageParam as string) || undefined,
                }),
            initialPageParam: "",
            getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
            staleTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            // Persists whole {pages, pageParams}; cast bridges persisterFn's pageParam-less typing.
            persister: catalogPersister.persisterFn as QueryPersister<
                TriggerCatalogIntegrationsResponse,
                QueryKey,
                unknown
            >,
        }
    })

export const useTriggerCatalogIntegrations = () => {
    const query = useAtomValue(triggerCatalogIntegrationsInfiniteAtom)
    const setSearch = useSetAtom(triggerIntegrationsSearchAtom)

    const integrations = useMemo<TriggerCatalogIntegration[]>(() => {
        const pages = query.data?.pages ?? []
        return pages.flatMap((p) => p.integrations ?? [])
    }, [query.data?.pages])

    const total = useMemo(() => {
        const pages = query.data?.pages ?? []
        return pages.length > 0 ? (pages[0].total ?? 0) : 0
    }, [query.data?.pages])

    const pages = useCatalogPages(query, CHUNK_SIZE)

    return {...pages, integrations, total, setSearch}
}
