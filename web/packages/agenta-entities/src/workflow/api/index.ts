/**
 * Workflow API - HTTP functions
 */

export {
    // Query / List (Workflows)
    queryWorkflows,
    // Query / List (Variants)
    queryWorkflowVariants,
    // Query / List (Revisions)
    queryWorkflowRevisionsByWorkflow,
    queryWorkflowRevisionsByWorkflows,
    type WorkflowRevisionWindowing,
    queryWorkflowRevisions,
    // Retrieve (single revision by ref — slug/version/id)
    retrieveWorkflowRevision,
    // Agent build-kit overlay (reserved static workflow)
    AGENT_BUILD_KIT_WORKFLOW_SLUG,
    fetchAgentBuildKitOverlay,
    type AgentBuildKitOverlay,
    fetchAgentaToolsAccess,
    // Fetch (single revision by ID)
    fetchWorkflowRevisionById,
    // Inspect (resolve full schema including inputs)
    inspectWorkflow,
    type InspectWorkflowResponse,
    // Simple application fetch (carries the playground build-kit overlay)
    fetchSimpleApplication,
    type SimpleApplicationFetchResponse,
    // OpenAPI schema fetch (app workflow fallback)
    fetchWorkflowAppOpenApiSchema,
    type AppOpenApiSchemas,
    // Fetch (latest revision by workflow ID)
    fetchWorkflow,
    // Create
    createWorkflow,
    type CreateWorkflowPayload,
    type WorkflowRoleFlags,
    // Create Variant
    createWorkflowVariantApi,
    type CreateWorkflowVariantPayload,
    // Update
    updateWorkflow,
    type UpdateWorkflowPayload,
    // Commit revision
    commitWorkflowRevisionApi,
    type CommitWorkflowRevisionPayload,
    // Archive / Unarchive
    archiveWorkflow,
    archiveWorkflowVariant,
    archiveWorkflowRevision,
    unarchiveWorkflow,
    // Batch
    fetchWorkflowAgentFlags,
    fetchWorkflowsBatch,
    fetchWorkflowRevisionsByIdsBatch,
    // Schema
    fetchAgTypeSchema,
    // Harness capabilities catalog
    fetchHarnessCapabilities,
    fetchBuiltinModelEndpoints,
    // Catalog
    fetchWorkflowCatalogTemplates,
    type WorkflowCatalogTemplate,
    type WorkflowCatalogPreset,
    type WorkflowCatalogFlags,
    type WorkflowCatalogTemplatesResponse,
} from "./api"

export {
    AgentTemplateExportError,
    exportAgentTemplate,
    loadAgentTemplate,
    previewAgentTemplateExport,
    queryAgentTemplates,
    scanAgentTemplateSource,
    toAgentTemplateExportError,
    validateAgentTemplate,
    type AgentTemplateEntry,
    type AgentTemplateExportArchive,
    type AgentTemplateExportExcludedItem,
    type AgentTemplateExportFileEntry,
    type AgentTemplateExportMetadata,
    type AgentTemplateExportPin,
    type AgentTemplateExportPossibleSecret,
    type AgentTemplateExportPreviewResult,
    type AgentTemplateExportSelection,
    type AgentTemplateLoadRequest,
    type AgentTemplateLoadResult,
    type AgentTemplateRepositoryScan,
    type AgentTemplateSource,
    type AgentTemplateSourcePin,
    type AgentTemplatesQuery,
    type AgentTemplateValidationIssue,
    type AgentTemplateValidationResult,
    type InternalAgentTemplateSource,
    type SessionFileAgentTemplateSource,
    type UploadAgentTemplateSource,
} from "./agentTemplates"

// Runner subscription status (agent service, direct call)
export {
    fetchSubscriptionStatus,
    SUBSCRIPTION_RUNNER_STATES,
    SUBSCRIPTION_HARNESS_STATES,
    type SubscriptionRunnerState,
    type SubscriptionHarnessState,
    type SubscriptionStatusResponse,
} from "./subscriptionStatus"

// Create from template (legacy endpoint orchestration)
export {
    createAppFromTemplate,
    AppServiceType,
    extractDefaultsFromSchema,
    type CreateAppFromTemplateParams,
    type CreateAppFromTemplateResult,
} from "./createFromTemplate"

// Templates (evaluator catalog)
export {
    fetchEvaluatorTemplates,
    fetchEvaluatorCatalogPresets,
    type EvaluatorCatalogTemplate,
    type EvaluatorCatalogTemplatesResponse,
    type EvaluatorCatalogPreset,
    type EvaluatorCatalogPresetsResponse,
    /** @deprecated Use EvaluatorCatalogTemplate */
    /** @deprecated Use EvaluatorCatalogTemplatesResponse */
} from "./templates"
