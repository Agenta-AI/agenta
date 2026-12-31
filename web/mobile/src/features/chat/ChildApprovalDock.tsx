import {useCallback} from "react"

import {ApprovalDock, type DockAccess} from "@agenta/chat/dock"
import type {PendingApproval} from "@agenta/chat/model"
import {sessionRoutePath} from "@agenta/sessions/link"
import {actionableInteractionsQueryKey} from "@agenta/sessions/state"
import {useQueryClient} from "@tanstack/react-query"
import {useRouter} from "next/router"

import {sharingCopy} from "@/lib/sharingCopy"

import {sessionReadOnlyReason} from "./sessionReadOnly"
import {useApprovalActions} from "./useApprovalActions"
import {useSessionSharing} from "./useSessionSharing"

/** Another session's approvals, answered in that session by its own access rules. */
export const ChildApprovalDock = ({
    sessionId,
    sessionName,
    approvals,
    projectId,
    workspaceId,
}: {
    sessionId: string
    sessionName: string
    approvals: PendingApproval[]
    projectId: string
    workspaceId: string
}) => {
    const router = useRouter()
    const queryClient = useQueryClient()
    const {query, sharing, ownerName} = useSessionSharing(sessionId, projectId)
    // This chat watches only its own session: re-read the project's waiting rows after a submit.
    const refreshWaiting = useCallback(() => {
        void queryClient.invalidateQueries({queryKey: actionableInteractionsQueryKey(projectId)})
    }, [projectId, queryClient])
    const actions = useApprovalActions({sessionId, projectId, onSettled: refreshWaiting})

    const owner = ownerName || sharingCopy.ownerFallback
    const reason = sessionReadOnlyReason({sharing, agentHidden: sharing?.agent_hidden === true})
    const access: DockAccess = query.isError
        ? {kind: "unknown", retry: () => void query.refetch()}
        : !sharing
          ? {kind: "checking"}
          : reason
            ? {kind: "read-only", line: sharingCopy.approvalWaiting(owner)}
            : {kind: "can-answer"}

    return (
        <ApprovalDock
            approvals={approvals}
            respond={(id, approved, reason) => actions.respondOne({id, approved, reason})}
            respondAll={(ids, approved) => actions.respondAll({ids, approved})}
            access={access}
            composerHasDraft={false}
            asker={{
                sessionName,
                ownerName: owner,
                openSession: () =>
                    void router.push(
                        sessionRoutePath(`/w/${workspaceId}/p/${projectId}`, sessionId),
                    ),
            }}
        />
    )
}
