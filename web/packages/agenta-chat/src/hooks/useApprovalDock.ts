import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {ApprovalNotResumedError, isApprovalNotPendingError} from "@agenta/entities/session"
import {createT} from "@agenta/i18n"
import chatMessagesCatalog from "@agenta/i18n/catalogs/chat.messages"
import type {UIMessage} from "ai"

import type {ApprovalSubmissionOutcome} from "../assets/serverOwnedApproval"
import {getPendingApprovals, hasApprovedUnrunTool, type PendingApproval} from "../model/approvals"

const tNow = createT(chatMessagesCatalog)

type ApprovalResponse = void | ApprovalSubmissionOutcome

export interface UseApprovalDockArgs {
    messages: UIMessage[]
    /** Answer one gate; `reason` tells the agent why a gate was denied for the user. */
    respond: (args: {id: string; approved: boolean; reason?: string}) => Promise<ApprovalResponse>
    /** Answer one paused turn's gates in a single server transaction. */
    respondAll: (args: {ids: string[]; approved: boolean}) => Promise<ApprovalResponse>
}

export interface ApprovalDock {
    /** The pending gates, in transcript order. An answered gate stays until the transcript drops it. */
    approvals: PendingApproval[]
    /** Gates answered here whose transcript rows have not arrived: the host's in-flight check. */
    settledIds: ReadonlySet<string>
    /** Gates denied by a sent message, not in their dock: the host takes that dock away at once. */
    dismissedIds: ReadonlySet<string>
    /** Answer one gate. Rejects when the answer did not land, so the dock comes back. */
    respondOne: (args: {id: string; approved: boolean; reason?: string}) => Promise<void>
    /** Answer several gates of the turn at once. Rejects when the answer did not land. */
    respondAll: (args: {ids: string[]; approved: boolean}) => Promise<void>
    /** Deny every gate of this chat, from outside the dock: the host calls it when the user sends
     *  a message over the docks. Rejects when the denial fails. */
    dismiss: () => Promise<void>
    /** The turn holds an approval that has not run: the next message must queue, a steer cancels it. */
    mustQueue: () => boolean
}

/**
 * Headless approval state for one conversation: the pending gates and the calls that answer them.
 * The dock closes at once on an answer (the stack hides it), so this hook keeps no answered or
 * responding state; it only marks the gates in flight until the transcript catches up.
 */
export const useApprovalDock = ({
    messages,
    respond: onRespond,
    respondAll: onRespondAll,
}: UseApprovalDockArgs): ApprovalDock => {
    const approvals = useMemo(() => getPendingApprovals(messages), [messages])

    const [settledIds, setSettledIds] = useState<ReadonlySet<string>>(() => new Set())
    const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(() => new Set())
    const mark = useCallback((ids: readonly string[], settled: boolean) => {
        setSettledIds((prev) => {
            const next = new Set(prev)
            for (const id of ids) {
                if (settled) next.add(id)
                else next.delete(id)
            }
            return next
        })
    }, [])
    // The transcript caught up, so the marker has nothing left to track.
    useEffect(() => {
        setSettledIds((prev) => {
            if (prev.size === 0) return prev
            const live = approvals.filter((a) => prev.has(a.approvalId)).map((a) => a.approvalId)
            return live.length === prev.size ? prev : new Set(live)
        })
    }, [approvals])

    /** Gates whose saved answer resumed nothing: a second answer would be refused. */
    const savedIdsRef = useRef<ReadonlySet<string>>(new Set())
    const approvedIdsRef = useRef(new Set<string>())
    const settle = useCallback(
        async (ids: string[], approved: boolean, send: () => Promise<ApprovalResponse>) => {
            mark(ids, true)
            if (approved) for (const id of ids) approvedIdsRef.current.add(id)
            try {
                const outcome = await send()
                if (outcome?.recoverable === true) {
                    savedIdsRef.current = new Set([...savedIdsRef.current, ...ids])
                    throw new ApprovalNotResumedError()
                }
            } catch (error) {
                mark(ids, false)
                for (const id of ids) approvedIdsRef.current.delete(id)
                throw error
            }
        },
        [mark],
    )

    const respondOne = useCallback(
        ({id, approved, reason}: {id: string; approved: boolean; reason?: string}) =>
            settle([id], approved, () => onRespond({id, approved, ...(reason ? {reason} : {})})),
        [settle, onRespond],
    )
    const respondAll = useCallback(
        ({ids, approved}: {ids: string[]; approved: boolean}) =>
            settle(ids, approved, () => onRespondAll({ids, approved})),
        [settle, onRespondAll],
    )

    // Through refs: the host calls `dismiss` from a send handler with a stale closure.
    const approvalsRef = useRef(approvals)
    approvalsRef.current = approvals
    const settledIdsRef = useRef(settledIds)
    settledIdsRef.current = settledIds
    const openIds = useCallback(
        () =>
            approvalsRef.current
                .map((approval) => approval.approvalId)
                .filter((id) => !settledIdsRef.current.has(id)),
        [],
    )
    const messagesRef = useRef(messages)
    messagesRef.current = messages
    const mustQueue = useCallback(
        () =>
            approvalsRef.current.some(
                ({approvalId: id}) => approvedIdsRef.current.has(id) || savedIdsRef.current.has(id),
            ) || hasApprovedUnrunTool(messagesRef.current),
        [],
    )
    const dismiss = useCallback(async () => {
        const ids = openIds()
        if (ids.length === 0) return
        mark(ids, true)
        setDismissedIds(new Set(ids))
        const reopen = () => {
            mark(ids, false)
            setDismissedIds(new Set())
        }
        const unanswered = ids.filter((id) => !savedIdsRef.current.has(id))
        if (unanswered.length === 0) return
        let outcome: ApprovalResponse
        try {
            outcome = await onRespondAll({ids: unanswered, approved: false})
        } catch (error) {
            // No saved row to deny: the gate is already dead, and the message must still go out.
            if (isApprovalNotPendingError(error)) return
            reopen()
            throw error
        }
        // Recorded, but nothing resumes on its own: a steer now would wait on a run that never comes.
        if (outcome?.recoverable === true) {
            savedIdsRef.current = new Set([...savedIdsRef.current, ...unanswered])
            reopen()
            throw new Error(tNow("chat.messages.approvalNotResumed"))
        }
    }, [onRespondAll, mark, openIds])

    return {approvals, settledIds, dismissedIds, respondOne, respondAll, dismiss, mustQueue}
}
