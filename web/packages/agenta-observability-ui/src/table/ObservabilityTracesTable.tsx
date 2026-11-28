import type {ComponentType, ReactNode} from "react"
import {useCallback, useEffect, useMemo} from "react"

import {useT} from "@agenta/i18n"
import columnsCatalog from "@agenta/i18n/catalogs/observabilityUi.columns"
import {useObservability} from "@agenta/observability"
import {
    InfiniteVirtualTableFeatureShell,
    type InfiniteVirtualTableFeatureProps,
    type ResizableColumnsConfig,
    type TableFeaturePagination,
    type TableScopeConfig,
} from "@agenta/ui/table"
import {useStore} from "jotai"

import type {EvaluatorResultsCardProps} from "../cells/EvaluatorSummaryCell"
import {loadTraceCells} from "../cells/lazyTraceCells"
import {getObservabilityColumns} from "../columns/getObservabilityColumns"
import type {TraceRow} from "../columns/getObservabilityColumns"
import {useEvaluatorSlugs, useOwnEvaluatorColumns} from "../columns/useEvaluatorSlugs"

import {LazyTracesColumnsPanel} from "./LazyTracesColumnsPanel"
import {useTracesView} from "./TracesDisplayMenu"
import {
    ownEvaluatorKey,
    setTracesColumnsHidden,
    tracesHiddenKeys,
    tracesWithResetLayout,
    type TracesView,
} from "./tracesView"

/**
 * The traces table both surfaces render.
 *
 * `/m` and web/oss drew the same rows through two different shells, which is how they drifted:
 * the same change had to be made twice, and usually was not. They share this one now that
 * @agenta/ui is runtime antd-free, so `/m` can render the FULL shell — paging,
 * column-visibility persistence, row selection — instead of a reduced copy of it.
 *
 * What this owns is what both surfaces agree on: the columns, the row key, and paging driven
 * by `useObservability`. Everything else is forwarded, so a surface can bring its own
 * selection, scope or toolbar without a second implementation growing back.
 */
export interface ObservabilityTracesTableProps extends Omit<
    InfiniteVirtualTableFeatureProps<TraceRow>,
    "columns" | "rowKey" | "tableScope" | "pagination"
> {
    /**
     * Evaluator columns to append. Derived from the loaded traces when omitted, so a surface
     * gets them without knowing how: `/m` passing nothing is what left it silently without
     * evaluator columns before.
     */
    evaluatorSlugs?: string[]
    /** Replaces the table while the first page is in flight. */
    loadingState?: ReactNode
    /** Rendered inside the table, under the header, when there are no rows. */
    emptyState?: ReactNode
    onRowClick?: (record: TraceRow) => void
    tableScope?: Partial<TableScopeConfig>
    /**
     * Density, row height, hidden columns and widths, when the host keeps them (`useTracesView`)
     * to share with its Display menu. Without them the table keeps its own.
     */
    view?: TracesView
    onViewChange?: (change: (current: TracesView) => TracesView) => void
    /** The card a click on the Evaluators summary opens. */
    EvaluatorResultsCard?: ComponentType<EvaluatorResultsCardProps>
}

const DEFAULT_PAGE_SIZE = 50

export const ObservabilityTracesTable = ({
    evaluatorSlugs,
    loadingState,
    emptyState,
    onRowClick,
    tableScope,
    tableProps,
    store,
    view: hostView,
    onViewChange: hostOnViewChange,
    EvaluatorResultsCard,
    ...featureProps
}: ObservabilityTracesTableProps) => {
    const {
        traces,
        isLoading,
        fetchMoreTraces,
        resetTracePages,
        hasMoreTraces,
        isFetchingMore,
        traceCount,
    } = useObservability()

    // Start the cells' chunk now, next to the traces request, so it is there before the rows.
    useEffect(() => {
        void loadTraceCells()
    }, [])

    // The cells read page-level atoms; an isolated store leaves them empty.
    const ambientStore = useStore()

    // Derived here so neither host has to; an explicit prop still wins.
    const derivedSlugs = useEvaluatorSlugs()
    const slugs = useMemo(() => evaluatorSlugs ?? derivedSlugs, [evaluatorSlugs, derivedSlugs])
    const t = useT(columnsCatalog)
    const [ownView, setOwnView] = useTracesView()
    const view = hostView ?? ownView
    const onViewChange = hostOnViewChange ?? setOwnView
    const {density, rowHeight, hide, show, widths} = view
    // Not on the whole view: a width drag must not rebuild the column list.
    const hidden = useMemo(() => tracesHiddenKeys({hide, show}, slugs), [hide, show, slugs])
    const shownSlugs = useMemo(
        () => slugs.filter((slug) => !hidden.has(ownEvaluatorKey(slug))),
        [slugs, hidden],
    )
    const ownEvaluators = useOwnEvaluatorColumns(shownSlugs)
    const columns = useMemo(
        () =>
            getObservabilityColumns({
                t,
                density,
                rowHeight,
                ownEvaluators,
                EvaluatorResultsCard,
                onOpenTrace: onRowClick,
            }).filter((column) => !hidden.has(String(column.key))),
        // Not on `t`: a new language renders the table again anyway.
        [density, rowHeight, ownEvaluators, EvaluatorResultsCard, onRowClick, hidden],
    )

    const onHide = useCallback(
        (keys: string[], hide: boolean) =>
            onViewChange((current) => setTracesColumnsHidden(current, slugs, keys, hide)),
        [onViewChange, slugs],
    )
    const onResetLayout = useCallback(() => onViewChange(tracesWithResetLayout), [onViewChange])
    const columnsPanel = useCallback(
        (_controls: unknown, close: () => void) => (
            <LazyTracesColumnsPanel
                evaluatorSlugs={slugs}
                hidden={hidden}
                onHide={onHide}
                onResetLayout={onResetLayout}
                onClose={close}
            />
        ),
        [slugs, hidden, onHide, onResetLayout],
    )
    const resizable = useMemo<ResizableColumnsConfig>(
        () => ({
            widths,
            onWidthsChange: (next) => onViewChange((current) => ({...current, widths: next})),
        }),
        [widths, onViewChange],
    )

    const scope = useMemo<TableScopeConfig>(
        () => ({
            scopeId: "observability-traces-table",
            pageSize: DEFAULT_PAGE_SIZE,
            ...tableScope,
        }),
        [tableScope],
    )

    // Paging comes from the same hook on both surfaces, so neither has to assemble it.
    const pagination = useMemo<TableFeaturePagination<TraceRow>>(
        () => ({
            rows: traces as TraceRow[],
            loadNextPage: () => fetchMoreTraces(),
            resetPages: resetTracePages,
            paginationInfo: {
                hasMore: hasMoreTraces,
                nextCursor: null,
                nextOffset: null,
                isFetching: isFetchingMore,
                totalCount: traceCount,
            },
        }),
        [traces, fetchMoreTraces, resetTracePages, hasMoreTraces, isFetchingMore, traceCount],
    )

    if (isLoading && traces.length === 0 && loadingState) return <>{loadingState}</>

    return (
        <InfiniteVirtualTableFeatureShell<TraceRow>
            {...featureProps}
            store={store ?? ambientStore}
            tableScope={scope}
            columns={columns}
            resizableColumns={resizable}
            columnVisibilityMenuRenderer={columnsPanel}
            rowKey={(record) => record.span_id || record.key || ""}
            pagination={pagination}
            tableProps={{
                // Part of this table's identity, not either app's: without them /m rendered
                // the same rows with no cell borders and a non-sticky header.
                bordered: true,
                sticky: true,
                ...tableProps,
                ...(emptyState ? {locale: {...tableProps?.locale, emptyText: emptyState}} : {}),
                ...(onRowClick
                    ? {
                          onRow: (record: TraceRow, index?: number) => ({
                              ...tableProps?.onRow?.(record, index),
                              onClick: () => onRowClick(record),
                          }),
                      }
                    : {}),
            }}
        />
    )
}

export default ObservabilityTracesTable
