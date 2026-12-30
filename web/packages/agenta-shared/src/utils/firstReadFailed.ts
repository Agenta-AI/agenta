/**
 * True from the first failed read until data arrives. A refetch with no data puts the query back
 * to `pending`, so `isError` alone would swap the error and its busy Retry for the skeleton.
 */
export const firstReadFailed = (query: {data: unknown; errorUpdateCount: number}): boolean =>
    query.data === undefined && query.errorUpdateCount > 0
