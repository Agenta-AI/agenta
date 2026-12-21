import type {ReactNode} from "react"

import {AgentMark} from "../../components/changeParts"
import {useChangeVersionsMany} from "../../hooks/useChangeVersions"
import {changeAgentName} from "../../model/approvalPreview"
import type {PendingApproval} from "../../model/approvals"

import {sharedSource, useSourceIdentity} from "./source"
import {isChangeTool, useDescribedApprovals} from "./useDescribedApprovals"

/**
 * The name and mark an approval dock shows in its header, for the host's stack entry (its edge
 * shows the same). Another session's dock is named by the session instead.
 */
export const useApprovalDockIdentity = (
    approvals: PendingApproval[],
    entityId?: string,
    /** Draws the chat's own agent with the plain mark; a host outside the dock's features sets it. */
    plainAgent?: boolean,
): {name: string; mark: ReactNode} => {
    const source = useSourceIdentity(sharedSource(approvals), entityId, 24, plainAgent)
    const changes = approvals.length > 0 && approvals.every(isChangeTool)
    const previews = useDescribedApprovals(changes ? approvals : [])
    const versions = useChangeVersionsMany(
        previews.map((preview) => (preview.header ? undefined : preview.base)),
    )
    const agents = [
        ...new Set(previews.map((preview, index) => changeAgentName(preview, versions[index]))),
    ]
    const agent = agents.length === 1 ? agents[0] : undefined
    if (!changes || !agent) return {name: source.name, mark: source.mark}
    const created = Boolean(previews[0]?.header)
    return {
        name: agent,
        mark: <AgentMark workflowId={created ? undefined : versions[0]?.workflowId} />,
    }
}
