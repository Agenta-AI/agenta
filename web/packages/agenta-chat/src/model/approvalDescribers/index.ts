/**
 * Built-in approval describers, shipped by the package so every host renders the same plain-language
 * card without registering anything. Resolved as a VALUE fallback (see `describeApproval`), never as
 * an import-time side effect — a `sideEffects: false` boundary would tree-shake side-effect
 * registration away, exactly the hazard the client-tool registry documents.
 */
import type {ApprovalDescriber} from "../../skin/types"

import {describeCreateAgent, describeEditAgentConfig} from "./describeAgentChanges"
import {
    describeCreateAgentSchedule,
    describeCreateAgentSubscription,
    describeWriteAgentFile,
    describeWriteDrive,
} from "./describeAgentWrites"
import {describeCommitRevision} from "./describeCommitRevision"
import {describeRunTool} from "./describeRunTool"
import {describeStartSession} from "./describeStartSession"

export {describeCommitRevision, describeOperationItems} from "./describeCommitRevision"
export {
    agentCallTarget,
    describeCreateAgent,
    describeEditAgentConfig,
    summarizeAgentCall,
} from "./describeAgentChanges"
export {describeRunTool, describeStartSession}
export {describeCreateAgentSchedule, describeCreateAgentSubscription, describeWriteAgentFile}
export {describeConfigChanges, parseChangePreview, type DescribedChanges} from "./describeChanges"
export {parseApprovedContentManifest} from "./approvedContentManifest"
export type {ApprovedContentManifestValue} from "./approvedContentManifest"
export {
    operationLabel,
    parseRevisionOperations,
    readableTarget,
    type RevisionOperationPreview,
} from "./operationsPreview"

/** Keyed by the CANONICAL tool name (`describeApproval` canonicalizes before lookup). */
export const BUILTIN_APPROVAL_DESCRIBERS: Record<string, ApprovalDescriber> = {
    commit_revision: describeCommitRevision,
    create_agent: describeCreateAgent,
    create_agent_schedule: describeCreateAgentSchedule,
    create_agent_subscription: describeCreateAgentSubscription,
    edit_agent_config: describeEditAgentConfig,
    run_tool: describeRunTool,
    start_session: describeStartSession,
    write_agent_file: describeWriteAgentFile,
    write_drive: describeWriteDrive,
}
