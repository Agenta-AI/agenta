import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {catalogPersister} from "@agenta/shared/api/persist"
import type {QueryKey, QueryPersister} from "@tanstack/react-query"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {atomWithInfiniteQuery} from "jotai-tanstack-query"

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
const PREFETCH = 2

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

/** Pages to hold after a sentinel hit; counted from what is loaded, so a warm cache still grows. */
export const nextCatalogTarget = (target: number, loaded: number) =>
    Math.max(target, loaded) + PREFETCH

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

    // --- Prefetch logic ---
    // targetPages = minimum number of pages we want loaded.
    // Starts at 1 + PREFETCH (initial load + prefetch buffer).
    // Each sentinel hit adds PREFETCH more (replenish the buffer).
    const [targetPages, setTargetPages] = useState(1 + PREFETCH)
    const loadedPages = query.data?.pages?.length ?? 0

    // Reset target when query resets (search change clears pages)
    const prevLoadedRef = useRef(loadedPages)
    useEffect(() => {
        if (loadedPages === 0 && prevLoadedRef.current > 0) {
            setTargetPages(1 + PREFETCH)
        }
        prevLoadedRef.current = loadedPages
    }, [loadedPages])

    // Sentinel callback — user scrolled to the prefetch point, request PREFETCH more pages
    const requestMore = useCallback(() => {
        setTargetPages((t) => nextCatalogTarget(t, loadedPages))
    }, [loadedPages])

    // Keep fetching until loaded >= target
    useEffect(() => {
        if (loadedPages < targetPages && query.hasNextPage && !query.isFetchingNextPage) {
            query.fetchNextPage()
        }
    }, [loadedPages, targetPages, query.hasNextPage, query.isFetchingNextPage, query.fetchNextPage])

    return {
        integrations,
        total,
        prefetchThreshold: PREFETCH * CHUNK_SIZE,
        isLoading: query.isPending,
        isFetching: query.isFetching,
        isFetchingNextPage: query.isFetchingNextPage,
        hasNextPage: query.hasNextPage ?? false,
        error: query.error,
        requestMore,
        setSearch,
        setCategory,
        refetch: query.refetch,
    }
}
