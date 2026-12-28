/**
 * Workflow Entity Module
 *
 * Provides molecules and utilities for managing Workflow entities.
 * Unlike evaluators which hardcode `is_evaluator: true`, workflows
 * accept optional flags for flexible querying and creation.
 *
 * ## Overview
 *
 * This module exports:
 * - **Molecule** - Unified state management for workflow entities
 * - **Schemas** - Zod schemas for validation
 * - **API functions** - HTTP functions for CRUD operations
 * - **Types** - TypeScript interfaces (including flag types)
 * - **Runnable extension** - Atoms for playground integration
 *
 * ## Quick Start
 *
 * ```typescript
 * import { workflowMolecule } from '@agenta/entities/workflow'
 *
 * // Reactive atoms (for useAtomValue, atom compositions)
 * const data = useAtomValue(workflowMolecule.selectors.data(workflowId))
 * const isDirty = useAtomValue(workflowMolecule.selectors.isDirty(workflowId))
 * const isChat = useAtomValue(workflowMolecule.selectors.isChat(workflowId))
 * const flags = useAtomValue(workflowMolecule.selectors.flags(workflowId))
 *
 * // Write atoms (for use in other atoms with set())
 * set(workflowMolecule.actions.update, workflowId, { data: { parameters: newParams } })
 * set(workflowMolecule.actions.discard, workflowId)
 *
 * // Imperative API (for callbacks outside React/atom context)
 * const data = workflowMolecule.get.data(workflowId)
 * workflowMolecule.set.update(workflowId, { data: { parameters: newParams } })
 * ```
 */

// Side-effect: register snapshot adapter with the registry
import "./snapshotAdapter"

// ============================================================================
// MOLECULE (Primary API)
// ============================================================================

export {workflowMolecule, type WorkflowMolecule, type WorkflowType} from "./state/molecule"

export {
    agentFlagsQueryOptions,
    deriveWorkflowTypeFromRevision,
    ensureAgentFlags,
    selectAgentWorkflows,
    selectNonAgentWorkflows,
    withAgentFlags,
} from "./state/helpers"

// Per-harness capability map from the `/inspect` response `meta` (agent playground picker).
export {
    harnessCapabilitiesAtomFamily,
    harnessCatalogFailedAtom,
    retryHarnessCatalogAtom,
    contextWindowForModel,
    modalitiesForModel,
    type HarnessCapabilities,
    type HarnessCapabilitiesMap,
    type ModelCatalogEntry,
    type ModelPricing,
    type ModelRatings,
} from "./state/inspectMeta"

// Live runner subscription status for the selected harness (self-managed credentials card).
export {
    subscriptionStatusKey,
    subscriptionStatusQueryAtomFamily,
    SUBSCRIPTION_STATUS_QUERY_HARNESS,
    resolveSubscriptionStatus,
    type SubscriptionStatusDisplay,
    type SubscriptionStatusTone,
} from "./state/subscriptionStatus"

export {
    agentModelCandidatesAtomFamily,
    builtinModelEndpointsQueryAtom,
    loadAgentModelCandidates,
    resolveAgentModelCandidateSources,
    type AgentModelCandidatesState,
} from "./state/agentModelCandidates"

// Needs setup: the items an agent names that are not ready where it runs.
export {
    agentRequirementsQueryAtomFamily,
    agentRequirementsAtomFamily,
    invalidateAgentRequirements,
} from "./state/agentRequirements"
export {
    retrieveWorkflowRevisionByRefs,
    type RetrievedWorkflowRevision,
    type WorkflowRevisionRefs,
} from "./api/retrieveRevisionByRefs"
export {
    retrievedWorkflowRevisionQueryAtomFamily,
    retrievedWorkflowRevisionFamilyKey,
    retrievedWorkflowRevisionQueryKey,
} from "./state/retrievedRevision"
export {
    BUILDER_AGENT_SLUG,
    builderAgentModelPendingAtomFamily,
    builderAgentRevisionIdQueryAtom,
    builderAgentWorkflowIdAtom,
} from "./state/builderAgent"
export {
    AGENT_NEEDS_SETUP_CODE,
    AGENT_NEEDS_SETUP_MESSAGE,
    canFixRequirement,
    requirementFixMessage,
    isPersonalRequirement,
    modelRequirement,
    requirementAtPath,
    requirementForItem,
    type AgentRequirementItem,
    type AgentRequirementsResult,
} from "./requirements"

export {
    type SubscriptionStatusResponse,
    type SubscriptionRunnerState,
    type SubscriptionHarnessState,
} from "./api/subscriptionStatus"

export {
    workflowAgentTemplateOverlayAtomFamily,
    workflowBuildKitUiStateAtomFamily,
    agentaToolsAccessAtom,
    workflowBuildKitScopeAtomFamily,
    migrateBuildKitStateAtom,
    workflowBuildKitEnabledAtomFamily,
    workflowBuildKitDisabledOpsAtomFamily,
    type BuildKitUiState,
    workflowBuildKitOverlayReadyAtomFamily,
    type AgentTemplate,
} from "./state"

// ============================================================================
// SCHEMAS & TYPES
// ============================================================================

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
    // Observability defaults
    defaultTraceTypeForWorkflow,
    type TraceTypeDefault,
    type ObservabilityTab,
    type WorkflowKindForTraceDefault,
    // Output schema utilities
    resolveInputSchema,
    resolveOutputSchema,
    resolveOutputSchemaProperties,
    resolveParameters,
    resolveParametersSchema,
    resolveScript,
} from "./core"

export {pickModelName} from "./core/pickModelName"

// Flag query type
export type {WorkflowQueryFlags} from "./core"

// Which evaluators a list shows
export {
    isHumanEvaluator,
    isManagedEvaluator,
    selectEvaluators,
    type EvaluatorCategory,
    type EvaluatorEntry,
    type EvaluatorListMode,
} from "./core"

// Which templates a create picker offers
export {
    ALL_EVALUATOR_TEMPLATES_TAB,
    CREATABLE_EVALUATOR_TEMPLATE_KEYS,
    buildEvaluatorTemplateTabs,
    evaluatorTemplateCategories,
    filterEvaluatorTemplates,
    selectCreatableEvaluatorTemplates,
    type EvaluatorTemplateTab,
} from "./core"

// The feedback fields of a human evaluator
export {
    CHOICE_FEEDBACK_TYPES,
    HUMAN_FEEDBACK_TYPES,
    NUMERIC_FEEDBACK_TYPES,
    humanEvaluatorMetricsFromSchema,
} from "./core"

export type {
    // API parameter types
    WorkflowListParams,
    WorkflowDetailParams,
    WorkflowReference,
    QueryResult,
} from "./core"

// ============================================================================
// EVALUATOR RESOLUTION
// ============================================================================

export {
    extractEvaluatorRef,
    deduplicateRefs,
    extractMetrics,
    toEvaluatorDefinitionFromWorkflow,
    toEvaluatorDefinitionFromRaw,
    type EvaluatorRef,
    type EvaluatorDefinition,
    type MetricColumnDefinition,
} from "./core"

// ============================================================================
// API FUNCTIONS
// ============================================================================

export {
    // Query / List
    queryWorkflows,
    // Query / List (Variants)
    queryWorkflowVariants,
    // Query / List (Revisions)
    queryWorkflowRevisionsByWorkflow,
    queryWorkflowRevisionsByWorkflows,
    queryWorkflowRevisions,
    archiveWorkflowRevision,
    type WorkflowRevisionWindowing,
    // Retrieve (single revision by ref — slug/version/id)
    retrieveWorkflowRevision,
    // Fetch (single revision by ID)
    fetchWorkflowRevisionById,
    // Inspect (resolve full schema)
    inspectWorkflow,
    type InspectWorkflowResponse,
    // Fetch (latest revision by workflow ID)
    fetchWorkflow,
    // Create
    createWorkflow,
    type CreateWorkflowPayload,
    // Create from template (legacy endpoint orchestration)
    createAppFromTemplate,
    AppServiceType,
    type CreateAppFromTemplateParams,
    type CreateAppFromTemplateResult,
    // Update
    updateWorkflow,
    type UpdateWorkflowPayload,
    // Archive / Unarchive
    archiveWorkflow,
    archiveWorkflowVariant,
    unarchiveWorkflow,
    // Batch
    fetchWorkflowAgentFlags,
    fetchWorkflowsBatch,
    // Schema
    fetchAgTypeSchema,
    // Catalog
    fetchWorkflowCatalogTemplates,
    type WorkflowCatalogTemplate,
    type WorkflowCatalogPreset,
    type WorkflowCatalogFlags,
    type WorkflowCatalogTemplatesResponse,
} from "./api"

// ============================================================================
// STATE ATOMS
// ============================================================================

export {
    // Project ID
    workflowProjectIdAtom,
    // App workflows list query (non-evaluator)
    appWorkflowsListQueryAtom,
    appWorkflowsListDataAtom,
    nonArchivedAppWorkflowsAtom,
    appWorkflowsListQueryStateAtom,
    promptWorkflowsListQueryStateAtom,
    agentWorkflowsListQueryStateAtom,
    appWorkflowsAgentFlagsQueryAtom,
    appWorkflowsWithAgentFlagsAtom,
    // Single workflow artifact by id (current-workflow resolution without listing all)
    workflowDetailQueryAtomFamily,
    // Union atoms (app + evaluator combined)
    workflowsListDataAtom,
    nonArchivedWorkflowsAtom,
    workflowsListQueryStateAtom,
    // Variant/Revision list queries
    workflowVariantsQueryAtomFamily,
    workflowVariantsListDataAtomFamily,
    workflowVariantsCachedListAtomFamily,
    workflowRevisionsQueryAtomFamily,
    workflowRevisionRefsByVariantAtomFamily,
    workflowVariantNewestVersionAtomFamily,
    workflowRevisionsListDataAtomFamily,
    // Revision by workflow
    workflowRevisionsByWorkflowQueryAtomFamily,
    workflowRevisionsByWorkflowListDataAtomFamily,
    type WorkflowRevisionRef,
    type WorkflowListRef,
    // Single entity
    workflowQueryAtomFamily,
    workflowIncludeArchivedAtom,
    workflowDraftAtomFamily,
    workflowBaseEntityAtomFamily,
    workflowEntityAtomFamily,
    workflowIsDirtyAtomFamily,
    // Mutations
    updateWorkflowDraftAtom,
    discardWorkflowDraftAtom,
    workflowDraftConsumedAtomFamily,
    registerWorkflowDraftCallbacks,
    clearWorkflowDraftCallbacks,
    // Cache invalidation
    invalidateWorkflowsListCache,
    invalidateWorkflowCache,
    invalidateAgentCommittedRevisionCache,
    revalidateAgentRevisionReads,
    seedCreatedWorkflowCache,
    // ListQueryState wrappers (for selection adapters and relations)
    workflowVariantsListQueryStateAtomFamily,
    workflowRevisionsListQueryStateAtomFamily,
    // Local drafts
    workflowLocalServerDataAtomFamily,
    workflowServerDataSelectorFamily,
    createLocalDraftFromWorkflowRevision,
    // Ephemeral workflows (from trace data)
    createEphemeralWorkflow,
    type CreateEphemeralWorkflowParams,
    // Cross-context ephemeral cleanup (drawer-create flows)
    discardLocalServerDataAtom,
    // Latest revision (derived from already-fetched data)
    workflowLatestRevisionIdAtomFamily,
    workflowAppTypeAtomFamily,
    workflowLatestRevisionQueryAtomFamily,
    reloadWorkflowLatestRevisionAtom,
    agTypeSchemaAtomFamily,
    // Agent icon (per-agent glyph + colour, stored on the artifact's tags)
    agentIconAtomFamily,
    readAgentIconTag,
    withAgentIconTag,
    type AgentIconRecord,
    type AgentIconSetting,
    readPersistedAgentType,
    // Artifact (workflow-level container — entity display name)
    workflowArtifactQueryAtomFamily,
    workflowArtifactScopedQueryAtomFamily,
    workflowVariantsScopedQueryAtomFamily,
    primeWorkflowArtifactCacheImperative,
    primeWorkflowRevisionDetailCacheImperative,
    // Commit / Archive
    commitWorkflowRevisionAtom,
    commitWorkflowRevision,
    type WorkflowCommitParams,
    type WorkflowCommitResult,
    type WorkflowCommitOutcome,
    type WorkflowCommitCallbacks,
    registerWorkflowCommitCallbacks,
    getWorkflowCommitCallbacks,
    clearWorkflowCommitCallbacks,
    invokeWorkflowCommitCallbacks,
    // Create Variant
    createWorkflowVariantAtom,
    type WorkflowCreateVariantParams,
    type WorkflowCreateVariantResult,
    type WorkflowCreateVariantOutcome,
    // Create from Ephemeral
    createWorkflowFromEphemeralAtom,
    type WorkflowCreateFromEphemeralParams,
    loadAgentTemplateFromEphemeralAtom,
    abandonAgentTemplateLoad,
    templateConnectionChoices,
    type LoadAgentTemplateFromEphemeralParams,
    agentTemplatesQueryAtom,
    agentTemplatesAtom,
    agentTemplatesStatusAtom,
    refetchAgentTemplatesAtom,
    agentTemplateLookupAtomFamily,
    type AgentTemplatesStatus,
    type AgentTemplateLookup,
    buildCreatePayloadFromEphemeral,
    type EphemeralCreatePayload,
    archiveWorkflowRevisionAtom,
    type WorkflowArchiveParams,
    type WorkflowArchiveResult,
    type WorkflowArchiveOutcome,
    type WorkflowArchiveCallbacks,
    registerWorkflowArchiveCallbacks,
    clearWorkflowArchiveCallbacks,
} from "./state"

// ============================================================================
// SELECTION CONFIG
// ============================================================================

export {
    workflowSelectionConfig,
    type WorkflowSelectionConfig,
    workflowRevisionSelectionConfig,
    type WorkflowRevisionSelectionConfig,
} from "./state"

// ============================================================================
// EVALUATOR UTILITIES (for evaluator-type workflows)
// ============================================================================

export {
    // Evaluator-filtered list queries
    evaluatorsListQueryAtom,
    evaluatorsListDataAtom,
    nonArchivedEvaluatorsAtom,
    nonDeterministicEvaluatorsAtom,
    // Lazy enrichment gate (defers the per-evaluator latest-revision fan-out)
    evaluatorEnrichmentActivatedAtom,
    activateEvaluatorEnrichmentAtom,
    // Templates
    evaluatorTemplatesQueryAtom,
    evaluatorTemplatesDataAtom,
    evaluatorTemplatesMapAtom,
    // Template lookup
    evaluatorTemplateByKeyAtomFamily,
    // Catalog presets
    evaluatorCatalogPresetsQueryAtomFamily,
    evaluatorPresetsAtomFamily,
    // Key map
    evaluatorKeyMapAtom,
    // Workflow display metadata (version count + last modified)
    evaluatorWorkflowMetaMapAtom,
    type EvaluatorWorkflowMeta,
    // Parent evaluator name lookup per revision
    evaluatorNameByRevisionAtomFamily,
    // Feedback metric schemas (observability annotation filter)
    evaluatorFeedbackSchemasAtom,
    type EvaluatorFeedbackSchema,
    // Evaluator configs (non-human, non-custom)
    evaluatorConfigsListDataAtom,
    evaluatorConfigsQueryStateAtom,
    evaluatorConfigRevisionsListDataAtom,
    evaluatorConfigRevisionsQueryStateAtom,
    // Human evaluators
    humanEvaluatorsListQueryAtom,
    humanEvaluatorsListDataAtom,
    // Cache invalidation
    invalidateEvaluatorsListCache,
    onEvaluatorMutation,
    // Create from template (entity lifecycle)
    createEvaluatorFromTemplate,
    // Human evaluator CRUD
    createHumanEvaluatorAtom,
    updateHumanEvaluatorAtom,
    buildHumanEvaluatorOutputsSchema,
    type CreateHumanEvaluatorParams,
    type UpdateHumanEvaluatorParams,
    type HumanEvaluatorMetric,
    type CreatedHumanEvaluator,
    // Selection config
    evaluatorSelectionConfig,
    type EvaluatorSelectionConfig,
    // App templates + ephemeral factory (app-create drawer flow)
    appTemplatesQueryAtom,
    appTemplatesDataAtom,
    createEphemeralAppFromTemplate,
    type AppType,
    type CreateEphemeralAppFromTemplateParams,
    // Agent creation preferences (last-used harness/model/connection default)
    agentCreationPrefsAtom,
    applyAgentCreationPrefs,
    ensureEnabledSandbox,
    type AgentCreationPrefs,
    DEFAULT_AGENT_TOOLS,
    isDefaultAgentTool,
} from "./state"

// ============================================================================
// TEMPLATES API
// ============================================================================

export {
    fetchEvaluatorTemplates,
    fetchEvaluatorCatalogPresets,
    type EvaluatorCatalogTemplate,
    type EvaluatorCatalogTemplatesResponse,
    type EvaluatorCatalogPreset,
    type EvaluatorCatalogPresetsResponse,
    /** @deprecated Use EvaluatorCatalogTemplate */
    /** @deprecated Use EvaluatorCatalogTemplatesResponse */
    validateAgentTemplate,
    scanAgentTemplateSource,
    previewAgentTemplateExport,
    exportAgentTemplate,
    toAgentTemplateExportError,
    AgentTemplateExportError,
    type AgentTemplateExportArchive,
    type AgentTemplateExportExcludedItem,
    type AgentTemplateExportFileEntry,
    type AgentTemplateExportMetadata,
    type AgentTemplateExportPin,
    type AgentTemplateExportPossibleSecret,
    type AgentTemplateExportPreviewResult,
    type AgentTemplateExportSelection,
    type AgentTemplateRepositoryScan,
    type AgentTemplateSource,
    type AgentTemplateSourcePin,
    type AgentTemplateValidationIssue,
    type AgentTemplateValidationResult,
} from "./api"

// ============================================================================
// RELATIONS
// ============================================================================

export {
    workflowToRevisionRelation,
    workflowToVariantRelation,
    workflowVariantToRevisionRelation,
    workflowsListAtom,
    registerWorkflowRelations,
} from "./relations"

// ============================================================================
// RUNNABLE EXTENSION
// ============================================================================

export {
    workflowRunnableExtension,
    runnableAtoms,
    runnableGet,
    // Schema selectors
    appRoutePathAtomFamily,
    appOpenApiSchemaAtomFamily,
    // Request payload
    requestPayloadAtomFamily,
    // Helpers
    resolveBuiltinAppServiceUrl,
} from "./state"

// ============================================================================
// SNAPSHOT ADAPTER
// ============================================================================

export {workflowSnapshotAdapter} from "./snapshotAdapter"

// ============================================================================
// AGENT TEMPLATES — the starter catalogue every create surface offers
// ============================================================================

export {
    ALL_TEMPLATES_CATEGORY,
    PROVIDERS,
    SHARE_TEMPLATE_IN_MARKETPLACE_MESSAGE,
    TEMPLATE_CATEGORY_ORDER,
    agentTemplateByKey,
    agentStarterTemplateFromEntry,
    agentTemplateSeed,
    categoryFromSlug,
    categorySlug,
    composioLogo,
    templateBuilderMessage,
    templateCategories,
    templateConnections,
    templatePrimaryProvider,
    templateProviderSlugs,
    templateToolCount,
    UNAVAILABLE_TEMPLATE_MESSAGE,
} from "./agentTemplates"
export type {
    AgentStarterTemplate,
    TemplateConnection,
    RequiredIntegration,
    TemplateExampleSession,
    TemplateTool,
} from "./agentTemplates"

export {
    detectAccounts,
    detectAccountsFromTemplate,
    detectAccountsFromText,
    requiredAccounts,
    suggestionAccounts,
} from "./detectAccounts"
export type {DetectedAccount} from "./detectAccounts"

export {
    appendSetupPreamble,
    buildSetupPreamble,
    canCreateAgent,
    isAccountSatisfied,
    outstandingRequired,
    setupStatus,
    setupStepNeeded,
} from "./agentSetup"
export type {AgentSetupSelection, AgentSetupStatus} from "./agentSetup"

export {agentRosterSearchAtom, matchesAgentQuery} from "./state/agentRoster"

export {
    commitAgentCredentialsAtom,
    AGENT_CREDENTIALS_CONFLICT_MESSAGE,
} from "./state/agentCredentials"

export {buildKitDefaultPermission, resolveBuildKitPermissions} from "./buildKitPolicy"
export {
    ALWAYS_ALLOW_AGENTA_TOOLS,
    readAgentaTools,
    writeAgentaTools,
    type AgentaToolsMap,
} from "./agentaTools"

export * from "./folder"
