import type {ReactNode} from "react"

import {AgentMark} from "../../components/changeParts"
import {useChangeVersionsMany} from "../../hooks/useChangeVersions"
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
): {name: string; mark: ReactNode} => {
    const source = useSourceIdentity(sharedSource(approvals), entityId)
    const changes = approvals.length > 0 && approvals.every(isChangeTool)
    const previews = useDescribedApprovals(changes ? approvals : [])
    const versions = useChangeVersionsMany(
        previews.map((preview) => (preview.header ? undefined : preview.base)),
    )
    const agents = [
        ...new Set(
            previews.map(
                (preview, index) =>
                    preview.header?.path[0] ?? versions[index].agentName ?? preview.agentName,
            ),
        ),
    ]
    const agent = agents.length === 1 ? agents[0] : undefined
    if (!changes || !agent) return {name: source.name, mark: source.mark}
    const created = Boolean(previews[0]?.header)
    return {
        name: agent,
        mark: <AgentMark workflowId={created ? undefined : versions[0]?.workflowId} />,
    }
}
