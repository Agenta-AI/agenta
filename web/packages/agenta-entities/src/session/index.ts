/**
 * `@agenta/entities/session` — durable Sessions API surface (PR #4916 + #4937/#4938).
 *
 * Thin Fern-backed accessors for the sessions/records/streams/interactions domain. Message
 * adaptation (record `AgentEvent` → renderer shape) stays in the consuming app, since it is
 * specific to that surface's message model.
 */
export {
    querySessionRecords,
    querySessionTranscript,
    querySessionTurns,
    fetchSessionSnapshot,
    queryInteractions,
    fetchInteraction,
    respondInteraction,
    transitionInteraction,
    interactionConflictCode,
    isInteractionConflict,
    isSettledInteractionConflict,
    querySessionStreams,
    readAliveStreams,
    querySessionsPage,
    querySessionsFlatPage,
    MAX_SESSION_IDS_PER_QUERY,
    querySessions,
    setSessionHeader,
    fetchSessionStream,
    removePendingSessionInput,
    sendPendingSessionInputNow,
    updatePendingSessionInput,
    type PendingInputAdmission,
    type PendingInputWriteOutcome,
    cancelSessionExecution,
    resumeSessionContinuation,
    killSession,
    deleteSession as deleteSessionRemote,
    archiveSession as archiveSessionRemote,
    unarchiveSession as unarchiveSessionRemote,
    querySessionMounts,
    queryAgentMounts,
    queryMountsBySlugs,
    queryMountFiles,
    queryLatestMountFiles,
    readMountFile,
    type MountFilesPage,
    type LatestMountFilesParams,
    type QueryRecordsParams,
    type QuerySessionTranscriptParams,
    type QuerySessionsPageParams,
    type QuerySessionsParams,
    type SessionScopedParams,
    type QueryInteractionsParams,
    type InteractionScopedParams,
    type RespondInteractionParams,
    type TransitionInteractionParams,
    type CancelSessionExecutionParams,
    type CancelSessionExecutionResult,
    type ResumeSessionContinuationParams,
} from "./api/api"
export {
    getSessionsClient,
    getMountsClient,
    projectScopedRequest,
    callFern,
    isAbortError,
    isConflictError,
} from "./api/client"
export {
    sessionRecordSchema,
    sessionRecordsQueryResponseSchema,
    sessionInteractionSchema,
    sessionStreamSchema,
    sessionLiveFrameSchema,
    sessionDurableEventSchema,
    sessionDurableEventTypeSchema,
    sessionRecordsReadStateSchema,
    sessionSnapshotSchema,
    pendingSessionInputSchema,
    sessionsQueryResponseSchema,
    sessionTurnSchema,
    sessionTurnsResponseSchema,
    type SessionTurn,
    type SessionTurnUsage,
    type SessionRecord,
    type SessionRecordsQueryResponse,
    type SessionInteraction,
    type SessionInteractionKind,
    type SessionInteractionStatusCode,
    type SessionStream,
    type SessionLiveFrame,
    type SessionDurableEvent,
    type SessionRecordsReadState,
    type SessionSnapshot,
    type SessionsQueryResponse,
    type SessionReference,
    type SessionOrigin,
    type SessionTriggerKind,
    type SessionExpansion,
    type SessionTrigger,
    type SessionDelivery,
    type SessionMessagePreview,
    type SessionWindowing,
    type PendingSessionInput,
    type CommandMode,
    mountFileSchema,
    mountSchema,
    type MountFile,
    type Mount,
} from "./core/schema"
export {
    fetchSessionSnapshotAtom,
    removePendingSessionInputAtom,
    sendPendingSessionInputNowAtom,
    updatePendingSessionInputAtom,
} from "./state/pendingInputs"
export {
    deriveStreamNest,
    deriveSessionLifecycle,
    refineLifecycleWithSandbox,
    livenessPollInterval,
    livenessRefetchInterval,
    SESSION_IDLE_POLL_MS,
    type LivenessPollInterval,
    type SessionLifecycle,
    type SessionStreamNest,
    type SandboxLiveness,
} from "./core/liveness"
export {deriveSessionRowStatus, type SessionRowStatus} from "./core/rowStatus"
export {
    sessionListQueryOptions,
    nextSessionCursor,
    sessionRowsFromPages,
    SESSIONS_PAGE_SIZE,
    type SessionListCursor,
    type SessionListFilters,
} from "./state/listOptions"
export {
    invalidateProjectSessionListQueries,
    invalidateSessionListQueries,
    invalidateSessionLivenessQueries,
} from "./state/invalidate"
export {shouldAdoptServerTranscript, type TranscriptAdoptionInput} from "./core/transcriptAdoption"
export {deriveMountRows, mountBreadcrumbs, type MountRow} from "./core/mountBrowser"
export {pickCwdMount} from "./core/mountSelection"
export {listedEntryAt, parentFolderOf} from "./core/pathUtils"
export {
    revalidateSessionTurnsAtom,
    revalidateSessionTurnsOnTurnEndAtom,
    sessionTurnsByTraceAtomFamily,
    sessionTurnsPendingAtomFamily,
    sessionTurnsQueryFamily,
    sessionTurnsQueryKey,
} from "./state/turns"
export {
    normalizeTraceId,
    turnFigures,
    turnsByTraceId,
    turnsMayChange,
    type TurnFigures,
} from "./core/turnFigures"
export {
    sessionRecordsQueryFamily,
    sessionRecordFileRecencyAtomFamily,
    revalidateSessionRecordsAtom,
    fetchSessionRecordsAtom,
    sessionRecordsQueryKey,
    type SessionRecordsFetchResult,
} from "./state/records"
export {
    sessionLivePreviewAtomFamily,
    clearSessionLivePreviewAtom,
    createSessionLivePreviewState,
    type SessionLivePreviewExecution,
    type SessionLivePreviewEntityState,
    type SessionLivePreviewState,
} from "./state/livePreview"
export {
    fetchSessionInteractionStatesAtom,
    hasWaitingInteraction,
    interactionStatesFromRows,
    interactionStatesFromWatchEvent,
    revalidateSessionInteractionsAtom,
    type SessionInteractionRowState,
    type SessionInteractionRowStates,
} from "./state/interactionStatus"
export {
    APPROVAL_NOT_PENDING,
    ApprovalNotPendingError,
    isApprovalNotPendingError,
    respondInteractionAnswerAtom,
    respondInteractionAnswersAtom,
    resumeSessionContinuationAtom,
} from "./state/interactionAnswer"
export {
    sessionMountsQueryFamily,
    mountFilesQueryFamily,
    latestMountFilesQueryFamily,
    mountRootQueryFamily,
    mountDirQueryFamily,
    mountFileContentQueryFamily,
    mountFolderListingQueryFamily,
    mountFileExistsAtomFamily,
    revalidateSessionMountsAtom,
    sessionMountsQueryKey,
    mountFilesQueryKey,
    latestMountFilesQueryKey,
    mountFileContentQueryKey,
    mountFolderListingQueryKey,
} from "./state/mounts"
export {
    detectFileActivity,
    drivePathFromToolPath,
    PATH_KEYS,
    fileRecencyFromRecords,
    mountPathMatchesToolPath,
    type DriveToolPath,
    type FileActivity,
    type FileActivityOp,
} from "./core/fileActivity"
export {
    sessionFileActivityAtomFamily,
    latestSessionFileActivityAtomFamily,
    recordFileActivityAtom,
    clearSessionFileActivityAtom,
    type SessionFileActivityEntry,
    type FileActivityEffect,
} from "./state/fileActivity"
export {
    clearSessionFresh,
    forgetSessionCreatedHere,
    freshSessionIds,
    isSessionCreatedHere,
    isSessionFresh,
    markSessionFresh,
} from "./core/freshSessions"
export {
    dropUnacceptedLocalSessionAtom,
    forgetLocalSessionsAtom,
    localSessionNameFromText,
    localSessionsAtom,
    markLocalSessionAcceptedAtom,
    registerLocalSessionAtom,
    type LocalSession,
} from "./core/localSessions"
