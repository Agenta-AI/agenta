/**
 * Workflow Core - Schemas and Types
 *
 * Pure types and schemas with no external dependencies.
 */

// Schemas and entity types
export {
    // Sub-schemas
    jsonSchemasSchema,
    workflowFlagsSchema,
    type WorkflowFlags,
    workflowDataSchema,
    type WorkflowData,
    // Workflow
    workflowSchema,
    workflowSchemas,
    type Workflow,
    // Variant schema (for 3-level hierarchy)
    workflowVariantSchema,
    type WorkflowVariant,
    workflowVariantResponseSchema,
    type WorkflowVariantResponse,
    workflowVariantsResponseSchema,
    type WorkflowVariantsResponse,
    // Response schemas
    workflowResponseSchema,
    type WorkflowResponse,
    workflowsResponseSchema,
    type WorkflowsResponse,
    workflowRevisionResponseSchema,
    type WorkflowRevisionResponse,
    workflowRevisionsResponseSchema,
    type WorkflowRevisionsResponse,
    // Windowing
    windowingResponseSchema,
    // URI utilities
    parseWorkflowKeyFromUri,
    isAgentUri,
    buildWorkflowUri,
    generateSlug,
    // Workflow type utilities
    WORKFLOW_TYPE_COLOR_MAP,
    getWorkflowTypeColor,
    getWorkflowTypeLabel,
    normalizeWorkflowTypeKey,
    type WorkflowTypeColor,
    // Evaluator-specific utilities (for evaluator-type workflows)
    parseEvaluatorKeyFromUri,
    isOnlineCapableEvaluator,
    hasFullPagePlaygroundUX,
    collectEvaluatorCandidates,
    // Output schema utilities
    resolveInputSchema,
    resolveOutputSchema,
    resolveOutputSchemaProperties,
    resolveParameters,
    resolveParametersSchema,
    resolveScript,
} from "./schema"

// Flag query type (for filtering)
export type {WorkflowQueryFlags} from "./schema"

// Which evaluators a list shows
export {
    isHumanEvaluator,
    isManagedEvaluator,
    selectEvaluators,
    type EvaluatorCategory,
    type EvaluatorEntry,
    type EvaluatorListMode,
} from "./selectEvaluators"

// Which templates a create picker offers
export {
    ALL_EVALUATOR_TEMPLATES_TAB,
    CREATABLE_EVALUATOR_TEMPLATE_KEYS,
    buildEvaluatorTemplateTabs,
    evaluatorTemplateCategories,
    filterEvaluatorTemplates,
    selectCreatableEvaluatorTemplates,
    type EvaluatorTemplateTab,
} from "./evaluatorTemplateCatalog"

// The feedback fields of a human evaluator
export {
    CHOICE_FEEDBACK_TYPES,
    HUMAN_FEEDBACK_TYPES,
    NUMERIC_FEEDBACK_TYPES,
    humanEvaluatorMetricsFromSchema,
} from "./humanEvaluatorMetrics"

// API parameter types
export type {
    WorkflowListParams,
    WorkflowDetailParams,
    WorkflowReference,
    QueryResult,
} from "./types"

// Evaluator resolution utilities
export {
    extractEvaluatorRef,
    deduplicateRefs,
    extractMetrics,
    toEvaluatorDefinitionFromWorkflow,
    toEvaluatorDefinitionFromRaw,
    type EvaluatorRef,
    type EvaluatorDefinition,
    type MetricColumnDefinition,
} from "./evaluatorResolution"

// Observability defaults (kept pure for unit-testability)
export {
    defaultTraceTypeForWorkflow,
    type TraceTypeDefault,
    type ObservabilityTab,
    type WorkflowKindForTraceDefault,
} from "./traceTypeDefault"
