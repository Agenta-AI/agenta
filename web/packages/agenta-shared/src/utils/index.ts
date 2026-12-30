/**
 * Utility functions for Agenta packages.
 */

export {createBatchFetcher} from "./createBatchFetcher"
export type {BatchFetcher, BatchFetcherOptions, BatchFnResponse} from "./createBatchFetcher"
export {
    isSlugInputValid,
    isValidHttpUrl,
    isValidRegex,
    isValidUUID,
    validateUUID,
} from "./validators"

// Platform detection (modifier-key naming)
export {isMacPlatform, modifierKeyLabel, altKeyPrefix, pushToTalkLabel} from "./platform"
// Overlay ownership detection
export {isField, isOnScreen, isOverlayOpen} from "./overlay"

// The playground's keyboard shortcut registry
export {
    PLAYGROUND_SHORTCUTS,
    SHORTCUT_GROUP_TITLES,
    getShortcut,
    shortcutAria,
    shortcutGroups,
    shortcutFaces,
    shortcutText,
} from "./shortcuts"
export type {Shortcut, ShortcutGroupId, ShortcutModifier} from "./shortcuts"

// Filtering utilities
export {filterItems} from "./filterItems"
export type {FilterItemLabel} from "./filterItems"

// Date/time utilities
export {default as dayjs} from "./dayjs"
export {normalizeEntityTimestamps, normalizeTimestamps, parseEntityDate} from "./entityTransforms"
export {timeAgo} from "./timeAgo"

// Path utilities for nested data navigation
export {
    collectPaths,
    deleteValueAtPath,
    // Typed path utilities for UI selection components
    extractTypedPaths,
    getChildCount,
    getItemsAtPath,
    getValueAtPath,
    getValueAtStringPath,
    hasValueAtPath,
    isExpandable,
    parsePath,
    setValueAtPath,
} from "./pathUtils"
export type {
    DataPath,
    ExtractTypedPathsOptions,
    PathItem,
    PathSegment,
    TypedPathInfo,
} from "./pathUtils"

// The query param a session is addressed by, on either app
export {SESSION_QUERY_PARAM} from "./sessionParam"

// The query params a drive selection and an open automation are linked by
export {
    AUTOMATION_QUERY_PARAM,
    DRIVE_QUERY_PARAM,
    formatDriveParam,
    parseDriveParam,
    readQueryParam,
    replaceQueryParam,
    shareUrlWithQueryParam,
    withQueryParam,
} from "./deepLinkParams"
export type {DriveLinkTarget} from "./deepLinkParams"

// Template variable validation (envelope-slot aware)
export {
    KNOWN_ENVELOPE_SLOTS,
    extractTemplateExpression,
    isValidTemplateVariable,
    validateTemplateVariable,
} from "./templateVariable"
export type {TemplateVariableValidation} from "./templateVariable"

// Type narrowing utilities
export {asRecord, getStringOrJson, safeStringify} from "./typeNarrowing"

// Chat message utilities
export {
    addFileToContent,
    addImageToContent,
    deriveToolViewModelFromResult,
    extractDisplayTextFromMessage,
    extractTextFromContent,
    getAttachments,
    hasAttachments,
    isChatMessageObject,
    isChatMessagesArray,
    normalizeMessagesFromField,
    removeAttachmentFromContent,
    tryParseArrayFromString,
    updateTextInContent,
} from "./chatMessage"
export {extractPromptTemplateContext, normalizeEnhancedMessages} from "./chatPrompts"

// Logger utilities
export {createLogger} from "./createLogger"
export type {LoggerOptions} from "./createLogger"

// JSON parsing utilities
export {
    parseStructuredJson,
    safeJson5Parse,
    stripJsonFence,
    tryParsePartialJson,
} from "./jsonParsing"

// Value shapes of the evaluation views (one detection order for cells, fields and full views)
export {
    detectValueShape,
    formatShapeNumber,
    hasMarkdownSyntax,
    lineCount,
    readValueMessage,
    TEXT_LONG_CHARS,
    TEXT_LONG_LINES,
    unwrapWrapperKey,
} from "./valueShape"
export type {DetectedValue, ValueMessage, ValueShape} from "./valueShape"
export {compareWithExpected} from "./valueCompare"
export type {CompareRow, CompareStatus, ExpectedComparison} from "./valueCompare"

// JSON detection utilities
export {
    inferLogicalType,
    isJsonString,
    isPlainObject,
    tryParseAsArray,
    tryParseAsObject,
    tryParseJson,
    tryParseJsonValue,
} from "./jsonDetection"
export type {JsonParseResult, LogicalType} from "./jsonDetection"

// Editor language detection utilities
export {detectEditorLanguage, getContentLanguage, type EditorLanguage} from "./editorLanguage"

// OpenAPI schema utilities
export {dereferenceSchema, type DereferencedSchemaResult} from "./openapi"

// API error utilities
export {errorStatus} from "./errorStatus"
export {
    extractApiErrorMessage,
    preserveResponseStatus,
    serverErrorMessage,
} from "./extractApiErrorMessage"
export type {ErrorWithResponseStatus} from "./extractApiErrorMessage"

// Formatting utilities
export {
    createFormatter,
    formatCompact,
    formatCompactNumber, // deprecated alias
    formatCurrency,
    formatCurrencyPrecise,
    formatLatency,
    formatNumber, // deprecated alias
    formatPercent,
    formatPreviewValue,
    formatSignificant,
    formatTokenUsage,
    formatTokens,
} from "./formatters/index"
export type {Formatter, FormatterOptions} from "./formatters/index"

// Token usage split into input, cache and output
export {splitTokenUsage} from "./tokenBreakdown"
export type {TokenBreakdown, TokenCounts} from "./tokenBreakdown"

// Enum label utilities
export {formatEnumLabel} from "./formatEnumLabel"
export {splitCuratedLabel, type CuratedLabel} from "./curatedLabel"

// Schema options utilities
export {getOptionsFromSchema} from "./schemaOptions"
export type {OptionGroup} from "./schemaOptions"

// Pluralization utilities
export {formatCount, pluralize} from "./pluralize"

// ID generation utilities
export {generateId} from "./generateId"

// Data URI / Base64 / URL detection utilities
export {
    dataUriToObjectUrl,
    extractDataUriMimeType,
    isBase64,
    isSafeAttachmentMimeType,
    isUrl,
} from "./dataUri"
export {
    isOwnBlobUrl,
    isSafeAttachmentUrl,
    sanitizeDataWithBlobUrls,
    type FileAttachment,
} from "./attachments"
export {quoteCsvCell} from "./csv"
export {downloadBlob, downloadCsv, downloadText} from "./download"

// Value extraction utilities (strip enhanced wrappers / metadata)
export {
    stripAgentaMetadataDeep,
    stripEmptyCollectionsDeep,
    stripEnhancedWrappers,
} from "./valueExtraction"

// Slug utilities
export {
    generateSlugWithExistingSuffix,
    generateSlugWithSuffix,
    getSlugSuffix,
    isValidSlug,
    regenerateSlugSuffix,
    slugifyBase,
    slugifyName,
    stripSlugSuffix,
    toEnvVarName,
} from "./slug"

// Status inference utilities
export {
    getStatusLabel,
    getStatusSeverity,
    inferStatusFromSummary,
    toFiniteNumber,
} from "./statusInference"
export type {ExecutionStatus, ExecutionSummary, StatusSeverity} from "./statusInference"

// Mapping utilities for input/output mappings
export {
    determineMappingStatus,
    getMappingStatusConfig,
    isMappingComplete,
    isMappingError,
    isMappingWarning,
    validateMappings,
} from "./mappingUtils"
export type {
    MappingLike,
    MappingStatus,
    MappingStatusConfig,
    MappingValidationResult,
} from "./mappingUtils"

// Gateway Tool Slug utilities
export {
    slugify as connectionSlugify,
    connectionDisplayName,
    defaultConnectionName,
    generateDefaultSlug,
    randomAlphanumeric,
} from "./connectionSlug"
export {
    buildGatewayToolSlug,
    humanizeActionKey,
    isGatewayToolSlug,
    parseGatewayToolSlug,
} from "./toolSlug"
export {skillDisplayName, stripStaticSkillPrefix} from "./skillDisplayName"

// Agent tool-permission policy vocabulary.
export {
    DEFAULT_PERMISSION_POLICY,
    PERMISSION_POLICY_OPTIONS,
    isPermissionPolicy,
    permissionPolicyLabel,
    permissionPolicyOptionsForEnum,
    type PermissionPolicy,
    type PermissionPolicyOption,
} from "./permissionPolicy"

// Gateway Tool JSON-Schema → form-field descriptor utilities
export {
    buildFormFieldsFromData,
    buildFormFieldsFromSchema,
    type BuildFormFieldsOptions,
    type FormFieldDescriptor,
} from "./gatewayToolSchema"

// Elicitation contract (chat interaction kinds, M1)
export {
    ELICITATION_RENDER_KIND,
    KNOWN_STRING_FORMATS,
    SECRET_FIELD_PATTERN,
    buildAcceptResult,
    buildCancelResult,
    buildDeclineResult,
    buildDegradationErrorText,
    deriveElicitationPartState,
    hasPriorElicitationDegradation,
    parseElicitationPayload,
    serializeElicitationContent,
    type ElicitationAction,
    type ElicitationFieldSchema,
    type ElicitationParseResult,
    type ElicitationPartState,
    type ElicitationRequestPayload,
    type ElicitationResult,
} from "./elicitation"

// The question form as ordered steps — the docked card's model
export {
    buildElicitationSteps,
    collectStepContent,
    formatStepValue,
    initialStepValues,
    isStepAnswered,
    parseSecretRefusal,
    validateStep,
    type ElicitationForm,
    type ElicitationStep,
    type ElicitationStepKind,
    type ElicitationStepOption,
    type ElicitationStepProblem,
} from "./elicitationSteps"

// Polling utilities
export {shortPoll} from "./shortPoll"

// URI utilities
export {removeTrailingSlash} from "./uriUtils"

// Trace ID conversion utilities (UUID ↔ OpenTelemetry)
export {uuidToSpanId, uuidToTraceId} from "./traceIds"

// LLM provider catalog (cross-cutting between secret entity and provider UI)
export {
    llmAvailableProviders,
    llmAvailableProvidersToken,
    normalizeProviderFamily,
} from "./llmProviders"

// Object cleanup utilities
export {removeEmptyFromObjects} from "./objectUtils"

// Mustache template parser (AST + structural validation)
export {parseMustache, walkMustache} from "./mustache"
export type {
    MustacheNode,
    TextNode,
    VariableNode,
    SectionNode,
    CommentNode,
    PartialNode,
    BlockNode,
    ParentNode,
    DelimiterNode,
    ParseError,
    ParseErrorKind,
    ParseResult,
    SourceSpan,
} from "./mustache"

export {
    DEFAULT_PAGE_TITLE,
    SESSION_TITLE_MAX_LENGTH,
    formatPageTitle,
    normalizeTitlePart,
    truncateTitlePart,
} from "./pageTitle"

export {shortTestcaseId} from "./shortTestcaseId"

export {SINGLE_ATTEMPT} from "./requestAttempts"
export {firstReadFailed} from "./firstReadFailed"
