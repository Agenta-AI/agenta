import {useCallback, useEffect, useRef, useState} from "react"

import {firstReadFailed} from "@agenta/shared/utils"

/** Pages read ahead of the end of the list. */
const PREFETCH = 2

/** What the paging needs of an infinite query. */
export interface CatalogPagesQuery {
    data: {pages: readonly unknown[]} | undefined
    errorUpdateCount: number
    isPending: boolean
    isError: boolean
    isFetching: boolean
    isFetchingNextPage: boolean
    isFetchNextPageError: boolean
    hasNextPage: boolean
    fetchNextPage: (options: {cancelRefetch: boolean}) => Promise<unknown>
    refetch: () => Promise<unknown>
}

/** Pages to hold after the list's end shows; counted from what is loaded, so a warm cache still grows. */
export const nextCatalogTarget = (target: number, loaded: number) =>
    Math.max(target, loaded) + PREFETCH

/**
 * The paging of every catalog list: it reads ahead of the end, and a page that fails stops it.
 * Only `retry`, or another search (another query), asks again.
 */
export function useCatalogPages(query: CatalogPagesQuery, pageSize: number) {
    const {hasNextPage, isError, isFetching, isFetchNextPageError} = query
    const {fetchNextPage, refetch} = query
    const loaded = query.data?.pages.length ?? 0
    const [target, setTarget] = useState(1 + PREFETCH)

    // Another search starts from its first page.
    const lastLoaded = useRef(loaded)
    useEffect(() => {
        if (loaded === 0 && lastLoaded.current > 0) setTarget(1 + PREFETCH)
        lastLoaded.current = loaded
    }, [loaded])

    const requestMore = useCallback(
        () => setTarget((current) => nextCatalogTarget(current, loaded)),
        [loaded],
    )

    useEffect(() => {
        // A render can come before the query says that it fetches: never ask twice for one page.
        if (loaded < target && hasNextPage && !isFetching && !isError)
            void fetchNextPage({cancelRefetch: false})
    }, [loaded, target, hasNextPage, isFetching, isError, fetchNextPage])

    const retry = useCallback(
        () => (isFetchNextPageError ? fetchNextPage({cancelRefetch: false}) : refetch()),
        [isFetchNextPageError, fetchNextPage, refetch],
    )

    return {
        /** Rows before the end at which the next pages are asked for. */
        prefetchThreshold: PREFETCH * pageSize,
        isLoading: query.isPending,
        isFetchingNextPage: query.isFetchingNextPage,
        hasNextPage,
        /** A read failed, the first or a next page; it stays failed while Retry runs. */
        failed: isError || firstReadFailed(query),
        retrying: isFetching,
        retry,
        requestMore,
    }
}
