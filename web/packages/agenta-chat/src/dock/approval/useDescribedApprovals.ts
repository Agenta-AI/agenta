import {useMemo} from "react"

import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import {useDriveHomeSlug} from "@agenta/entity-ui/drive"

import {useAgentDisplayNames} from "../../hooks/useAgentDisplayName"
import {useDriveNames} from "../../hooks/useDriveNames"
import {describeApproval, type ApprovalPreview} from "../../model/approvalPreview"
import type {PendingApproval} from "../../model/approvals"
import {canonicalToolName} from "../../skin/registry"

/** The tools whose approval saves or creates an agent. */
const CHANGE_TOOLS = new Set(["edit_agent_config", "create_agent", "commit_revision"])

export const isChangeTool = (approval: PendingApproval): boolean =>
    CHANGE_TOOLS.has(canonicalToolName(approval.toolName))

/** A preview that shows its changes in place (or says it cannot apply), not a sentence. */
export const showsChanges = (preview: ApprovalPreview): boolean =>
    Boolean(preview.changes?.length || preview.cannotApply || preview.header)

/**
 * Each gate in plain language, described again once the late lookups answer: the app's name (for
 * the first gate's sentence), the agents a call names, and the drives a change names.
 */
export const useDescribedApprovals = (approvals: PendingApproval[]): ApprovalPreview[] => {
    const homeSlug = useDriveHomeSlug()
    // A gate's payload is immutable; its preview can land after it.
    const key = approvals
        .map((approval) => `${approval.approvalId}:${approval.changePreview !== undefined}`)
        .join("|")
    const base = useMemo(
        () => approvals.map((approval) => describeApproval(approval, undefined, homeSlug)),
        // Keyed on the ids and preview arrivals: they are what change a description.
        [key, homeSlug],
    )
    const {integration} = useToolIntegrationDetail(base[0]?.sourceKey ?? "")
    const appName = integration?.name
    const agentRefs = useMemo(
        () => [...new Set(base.flatMap((preview) => (preview.agentRef ? [preview.agentRef] : [])))],
        [base],
    )
    const agentNames = useAgentDisplayNames(agentRefs)
    const driveRefs = useMemo(
        () => [...new Set(base.flatMap((preview) => preview.driveRefs ?? []))],
        [base],
    )
    const driveNames = useDriveNames(driveRefs.length ? driveRefs : undefined)
    return useMemo(
        () =>
            approvals.map((approval, index) => {
                const preview = base[index]
                const agentName = preview.agentRef ? agentNames[preview.agentRef] : undefined
                const app = index === 0 ? appName : undefined
                if (!app && !agentName && !(driveNames && preview.driveRefs?.length)) return preview
                return describeApproval(approval, app, homeSlug, agentName, driveNames)
            }),
        // `approvals` changes with `base`.
        [base, appName, agentNames, driveNames, homeSlug],
    )
}
