import {useMemo} from "react"

import {catalogPersister} from "@agenta/shared/api/persist"
import type {QueryKey, QueryPersister} from "@tanstack/react-query"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {atomWithInfiniteQuery} from "jotai-tanstack-query"

import {useCatalogPages} from "../../shared/useCatalogPages"
import {fetchToolIntegrations} from "../api"
import {dedupeBy} from "../core"
import type {
    ToolCatalogIntegration,
    ToolCatalogIntegrationDetails,
    ToolCatalogIntegrationsResponse,
} from "../core/types"

type CatalogIntegrationItem = ToolCatalogIntegration | ToolCatalogIntegrationDetails

const DEFAULT_PROVIDER = "composio"
const CHUNK_SIZE = 10

// Server-side search atom — set by the drawer, drives the query
export const toolIntegrationsSearchAtom = atom("")

// Active category filter (Composio `category` slug), or null for "all apps".
export const toolIntegrationsCategoryAtom = atom<string | null>(null)

/** What the catalog asks the server: a search from three characters, within the category. */
export const catalogQueryFilters = (search: string, category: string | null) => ({
    search: search.length >= 3 ? search : "",
    category,
})

export const toolCatalogIntegrationsInfiniteAtom =
    atomWithInfiniteQuery<ToolCatalogIntegrationsResponse>((get) => {
        const {search: effectiveSearch, category} = catalogQueryFilters(
            get(toolIntegrationsSearchAtom),
            get(toolIntegrationsCategoryAtom),
        )

        return {
            queryKey: [
                "tools",
                "catalog",
                "integrations",
                DEFAULT_PROVIDER,
                effectiveSearch,
                category ?? "",
            ],
            queryFn: async ({pageParam}) =>
                fetchToolIntegrations(DEFAULT_PROVIDER, {
                    search: effectiveSearch || undefined,
                    category: category || undefined,
                    limit: CHUNK_SIZE,
                    cursor: (pageParam as string) || undefined,
                    // Secondary (tool catalog / connected-tool names); yield to the render-critical
                    // playground queries. Low priority is a no-op once the drawer is open (no contention).
                    lowPriority: true,
                }),
            initialPageParam: "",
            getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
            staleTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            // Persists whole {pages, pageParams}; cast bridges persisterFn's pageParam-less typing.
            persister: catalogPersister.persisterFn as QueryPersister<
                ToolCatalogIntegrationsResponse,
                QueryKey,
                unknown
            >,
        }
    })

export const useToolCatalogIntegrations = () => {
    const query = useAtomValue(toolCatalogIntegrationsInfiniteAtom)
    const setSearch = useSetAtom(toolIntegrationsSearchAtom)
    const setCategory = useSetAtom(toolIntegrationsCategoryAtom)

    const integrations = useMemo<CatalogIntegrationItem[]>(() => {
        const pages = query.data?.pages ?? []
        // Dedupe by key across pagination boundaries — a cursor overlap can repeat an integration,
        // and duplicate React keys crash the grid render.
        return dedupeBy(
            pages.flatMap((p) => p.integrations ?? []),
            (i) => i?.key,
        )
    }, [query.data?.pages])

    const total = useMemo(() => {
        const pages = query.data?.pages ?? []
        return pages.length > 0 ? (pages[0].total ?? 0) : 0
    }, [query.data?.pages])

    const pages = useCatalogPages(query, CHUNK_SIZE)

    return {
        ...pages,
        integrations,
        total,
        isFetching: query.isFetching,
        setSearch,
        setCategory,
    }
}
