/**
 * @agenta/entities/evaluationRun
 *
 * Evaluation run entity — read-only access to evaluation run data
 * with automatic batch fetching for individual run queries.
 *
 * ## Quick Start
 *
 * ```typescript
 * import { evaluationRunMolecule } from '@agenta/entities/evaluationRun'
 *
 * // Read run data (batch-fetched automatically)
 * const data = useAtomValue(evaluationRunMolecule.selectors.data(runId))
 *
 * // Get annotation steps (evaluators)
 * const steps = useAtomValue(evaluationRunMolecule.selectors.annotationSteps(runId))
 *
 * // Get evaluator revision IDs from annotation step references
 * const ids = useAtomValue(evaluationRunMolecule.selectors.evaluatorRevisionIds(runId))
 * ```
 *
 * @packageDocumentation
 */

// ============================================================================
// MOLECULE
// ============================================================================

export {
    evaluationRunMolecule,
    type EvaluationRunMolecule,
    type AnnotationColumnDef as EvaluationRunAnnotationColumnDef,
    scenarioStepsQueryKey,
} from "./state/molecule"

// Per-scenario read-only molecules (cache-aware bulk prefetch).
// Used by ETL hydrate + downstream cell renderers.
export {
    evaluationResultMolecule,
    type EvaluationResultMolecule,
    type PrefetchResultsArgs,
    type PrefetchResultsOutcome,
} from "./state/resultMolecule"
export {
    evaluationMetricMolecule,
    type EvaluationMetricMolecule,
    type PrefetchMetricsArgs,
    type PrefetchMetricsOutcome,
} from "./state/metricMolecule"

// ============================================================================
// SCHEMAS & TYPES
// ============================================================================

export {
    // Enums
    evaluationRunStepTypeSchema,
    evaluationRunStepOriginSchema,
    evaluationRunMappingKindSchema,
    // Sub-schemas
    evaluationRunDataStepSchema,
    type EvaluationRunDataStep,
    type EvaluationRunStepReference,
    evaluationRunDataMappingSchema,
    type EvaluationRunDataMapping,
    evaluationRunDataSchema,
    evaluationRunFlagsSchema,
    type EvaluationRunFlags,
    // Entity
    evaluationRunSchema,
    type EvaluationRun,
    // Response
    evaluationRunResponseSchema,
    type EvaluationRunResponse,
    evaluationRunsResponseSchema,
    type EvaluationRunsResponse,
    // Evaluation Results (Scenario Steps)
    evaluationResultSchema,
    type EvaluationResult,
    evaluationResultsResponseSchema,
    type EvaluationResultsResponse,
    // Evaluation Metrics
    type EvaluationMetric,
    // Param types
    type EvaluationRunDetailParams,
    type EvaluationRunQueryParams,
    type EvaluationResultsQueryParams,
    // Run kind, status rules and the human run builder
    deriveEvaluationKind,
    EVALUATION_KIND_LABELS,
    humanizeRunStatus,
    isRunInProgress,
    isTerminalRunStatus,
    runDisplayStatus,
    runStatusTone,
    type EvaluationRunKind,
    type RunKindInput,
    type RunStatusTone,
    buildHumanRunConfig,
    evaluatorOutputKeys,
    annotationStepSlug,
    humanAnnotationMappings,
    humanAnnotationStep,
    type BuildHumanRunConfigInput,
    type HumanRunApp,
    type HumanRunEvaluator,
    type HumanRunSpec,
    type HumanRunStep,
    type HumanRunMapping,
    type HumanRunTestset,
    // Metric stats: summaries, chart rows and formats
    booleanTruePercent,
    format3Sig,
    formatCost,
    formatDuration,
    formatTokens,
    frequencyBars,
    isAggregatableMetric,
    isBooleanMetricStats,
    metricSummary,
    normalizeMetricStats,
    type MetricBar,
    type MetricBin,
    type MetricFrequency,
    type MetricStats,
    type MetricSummary,
    // Overview: evaluator rows, the "Passed" count and the meta tiles
    binaryCounts,
    buildCompareEvaluatorRows,
    buildCompareSummaryRows,
    buildEvaluatorRows,
    categorySegments,
    changeTone,
    chartValue,
    compareChange,
    compareRoles,
    compareRunOrder,
    formatMean,
    formatSigned,
    formatTileAmount,
    histogramBarsOf,
    isUnitScale,
    metricKind,
    passedTestCases,
    runFailures,
    runTiles,
    SCENARIO_METRICS_LIMIT,
    TILE_MISSING,
    TILE_PENDING,
    type CategorySegment,
    type CompareBetter,
    type CompareChange,
    type CompareEvaluatorRow,
    type CompareRoles,
    type CompareRowMetric,
    type CompareSummaryRow,
    type CompareTone,
    type EvaluatorRow,
    type EvaluatorRowMetric,
    type EvaluatorRowMetricInput,
    type EvaluatorRowStepInput,
    type HistogramBar,
    type MetricKind,
    type PassedState,
    type RunFailures,
    type RunTile,
    type RunTileDetail,
    type RunTileId,
    type RunTilesInput,
    // Overview: the toolbar over the evaluator table
    filterAndSortRows,
    lowestChartValue,
    type EvaluatorRowSort,
    type EvaluatorRowsView,
    // Overview: the "Metrics" chart and its picker
    buildMetricsChart,
    defaultChartSelection,
    type ChartMetric,
    type MetricsChartModel,
    type MetricsChartRun,
    // One evaluator on one test case: the result row and the drawer header count
    assertionSummary,
    EVALUATOR_ROW_INLINE_LIMIT,
    metricKindOfValue,
    sortEvaluatorResults,
    summarizeEvaluatorResult,
    type AssertionSummaryValue,
    type EvaluatorResultInline,
    type EvaluatorResultMetric,
    type EvaluatorResultMetricInput,
    type EvaluatorResultState,
    type EvaluatorResultSummary,
    // Human evaluators show apart: the one origin test
    isHumanOrigin,
    splitByOrigin,
    buildJudgeReview,
    readJudgeReview,
    JUDGE_REVIEW_LINK_KEY,
    judgeTraceKey,
    type JudgeReviewInput,
    type JudgeVerdict,
    reviewAgreement,
    type ReviewAgreement,
    // The evaluator list of the Configuration tab
    matchesEvaluatorSearch,
    runConfigEvaluatorSummary,
    type RunConfigEvaluatorItem,
    type RunConfigEvaluatorSummary,
    findScenarioTraceResult,
    buildQuerySlug,
    formatQueryFiltering,
    formatQuerySampleRate,
    flattenQueryConditions,
    LIVE_INVOCATION_FILTER,
    type StoredQueryCondition,
    parseSamplingRate,
    selectLiveEvaluators,
    type LiveFilterRow,
    // Shared evaluation logic (copied from the old app)
    buildRunStatsMap,
    INVOCATION_METRIC_PREFIX,
    invocationMetricValues,
    mergeMetricStats,
    runLevelMetricRow,
    selectRunMetricStats,
    type RunLevelRowPreference,
    type RunStatsMap,
    humanizeMetricPath,
    isTextOutputMetric,
    RUN_LIST_INVOCATION_COLUMNS,
    runListColumns,
    runMetricCellView,
    visibleRunListColumns,
    type ColumnsRun,
    type RunListColumns,
    type RunListEvaluatorGroup,
    type RunListInvocationColumn,
    type RunListMetricColumn,
    type RunListReferenceColumn,
    type RunMetricCellView,
    formatMetricNumber,
    formatMetricValue,
    humanizeMetricLabel,
    METRIC_PLACEHOLDER,
    metricCellText,
    scenarioMetricStats,
    stepMetricStats,
    columnGroupCheck,
    setColumnsVisible,
    type ColumnGroupCheck,
    buildRunEditBody,
    type RunEditBody,
    type RunEditInput,
    type RunStepOrigin,
    runTagLabels,
    buildRunReferencePayload,
    buildRunsQueryBody,
    countRunListFilters,
    runListTabFlags,
    type RunFlagsFilter,
    type RunListFilterState,
    type RunListTab,
    type RunReferenceFilterKey,
    type RunReferenceFilters,
    type RunReferencePayload,
    type RunsQueryBody,
    type RunsQueryInput,
    type RunsQueryWindowing,
    buildCsv,
    csvCell,
    metricExportHeader,
    metricExportValue,
    runExportCreatedAt,
    runExportFilename,
    runExportKind,
    runExportName,
    runExportStatus,
    runListExportHeaders,
    runListExportRow,
    RUN_LIST_REFERENCE_LABELS,
    type RunExportInput,
    type RunListExportNames,
    COMPARE_QUERY_KEY,
    COMPARE_STATUS_FILTERS,
    compareBlockReason,
    compareCandidates,
    compareMetricKey,
    compareParamValue,
    compareRunIds,
    compareStatusCounts,
    compareStatusGroup,
    filterCompareRuns,
    matchCompareGroupKey,
    matchCompareRows,
    MAX_COMPARISON_RUNS,
    parseCompareParam,
    runComparisonStructure,
    runConfigDiff,
    toggleCompareRun,
    type CompareBlockReason,
    type CompareRunInput,
    type CompareStatusFilter,
    type RunComparisonStructure,
    type RunConfigDiff,
    type RunConfigIdentity,
} from "./core"

// ============================================================================
// API
// ============================================================================

export {
    fetchEvaluationRun,
    queryEvaluationRuns,
    queryEvaluationResults,
    queryEvaluationRunsPage,
    evaluationRunsListQueryKey,
    evaluationRunQueryKey,
    seedEvaluationRunCache,
    deleteEvaluationRuns,
    editEvaluationRun,
    addRunSteps,
    openEvaluationRun,
    processNewEvaluatorSteps,
    startOnlineEvaluation,
    stopOnlineEvaluation,
    createAutoEvaluationRuns,
    createHumanEvaluationRun,
    createLiveEvaluation,
    fetchAllTestcaseIds,
    DEFAULT_EVALUATION_CONCURRENCY,
    type EvaluationRunsPageParams,
    type EvaluationRunReferenceFilter,
    type EvaluationRunsPage,
    type EvaluationRunsListKeyParams,
    type EvaluationRunActionParams,
    type EvaluationConcurrency,
    type CreateAutoEvaluationRunsParams,
    type CreateAutoEvaluationRunsResult,
    type CreateLiveEvaluationParams,
    findEvaluationRunsUsing,
    // Run details
    queryEvaluationScenariosPage,
    queryRunLevelMetrics,
    queryRunFailedSteps,
    queryRunScenarioMetrics,
    type EvaluationRunScenario,
    type FailedStep,
    type EvaluationScenariosPage,
    type EvaluationScenariosPageParams,
    // Live evaluation queries
    queryLiveQueryRevisions,
    queryLiveQueries,
    type LiveQuery,
    type LiveQueryRevision,
} from "./api"

// ============================================================================
// STATE
// ============================================================================

export {
    evaluationRunQueryAtomFamily,
    scenarioStepsQueryAtomFamily,
    invalidateEvaluationRunCache,
    // Run details page
    runHeaderAtomFamily,
    runReferencesAtomFamily,
    runQueryConfigQueryAtomFamily,
    type RunQueryConfig,
    runLevelMetricsQueryAtomFamily,
    runLevelMetricsQueryKey,
    runMetricCatalogAtomFamily,
    runScenarioMetricsQueryAtomFamily,
    runScenarioMetricsQueryKey,
    buildRunMetricCatalog,
    INVOCATION_METRICS,
    metricLabel,
    RUN_METRICS_REFRESH_MS,
    type RunEvaluatorReference,
    type RunHeader,
    type RunMetricEntry,
    type RunQueryReference,
    type RunReferences,
    type RunTestsetReference,
    type TemporalMetricPoint,
    liveQueryRevisionQueryAtomFamily,
    liveQueryRevisionQueryKey,
} from "./state"
