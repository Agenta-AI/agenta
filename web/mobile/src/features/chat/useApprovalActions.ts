import {useCallback, useRef} from "react"

import {
    ApprovalNotPendingError,
    ApprovalNotResumedError,
    isInteractionConflict,
    queryInteractions,
    respondInteraction,
    type SessionInteraction,
} from "@agenta/entities/session"

import {selectApprovalRows} from "./approvalTargets"
import {buildApprovalAnswer} from "./steer"

/** Answers a session's approvals; each call rejects when the answer did not land. */
export interface ApprovalResponder {
    respondOne: (args: {id: string; approved: boolean; reason?: string}) => Promise<void>
    respondAll: (args: {ids: string[]; approved: boolean}) => Promise<void>
}

const answerTurn = async (
    projectId: string,
    rows: SessionInteraction[],
    approved: boolean,
    reason?: string,
): Promise<{resumes: boolean}> => {
    const ids = rows.map((row) => row.id as string).sort()
    const answer = buildApprovalAnswer(approved, reason)
    try {
        const result = await respondInteraction({
            interactionId: ids[0],
            projectId,
            ...(rows.length === 1
                ? {answer}
                : {answers: rows.map((row) => ({interactionId: row.id as string, answer}))}),
            expectedExecutionId: rows[0].turn_id ?? undefined,
            idempotencyKey: `approval:${ids.join(",")}:${approved ? "approve" : "deny"}`,
        })
        return {resumes: result?.execution?.state !== "recoverable"}
    } catch (error) {
        // Someone (another tab, the owner) answered first: the request is gone, not failed.
        if (isInteractionConflict(error)) throw new ApprovalNotPendingError()
        throw error
    }
}

/**
 * Answers approvals through the detached respond route
 * (`POST /sessions/interactions/{id}/respond`); the interactions worker resumes the run warm.
 */
export const useApprovalActions = ({
    sessionId,
    projectId,
    onSettled,
}: {
    sessionId: string
    projectId: string
    /** Called when a submit ends, answered or failed; not for a saved answer that resumes nothing. */
    onSettled?: () => void
}): ApprovalResponder => {
    const onSettledRef = useRef(onSettled)
    onSettledRef.current = onSettled

    const submit = useCallback(
        async (tokens: string[], approved: boolean, reason?: string) => {
            let resumes = true
            try {
                // Never answer a stale gate: re-read the actionable rows.
                const rows = selectApprovalRows(
                    await queryInteractions({sessionId, projectId, actionableOnly: true}),
                    tokens,
                )
                if (rows.length === 0) throw new ApprovalNotPendingError()
                const byTurn = new Map<string, SessionInteraction[]>()
                for (const row of rows) {
                    const key = row.turn_id ?? ""
                    byTurn.set(key, [...(byTurn.get(key) ?? []), row])
                }
                for (const turnRows of byTurn.values()) {
                    const answered = await answerTurn(projectId, turnRows, approved, reason)
                    resumes &&= answered.resumes
                }
                if (!resumes) throw new ApprovalNotResumedError()
            } finally {
                // A re-read drops the answered gate, and the notice on its dock with it.
                if (resumes) onSettledRef.current?.()
            }
        },
        [sessionId, projectId],
    )

    const respondOne = useCallback(
        ({id, approved, reason}: {id: string; approved: boolean; reason?: string}) =>
            submit([id], approved, reason),
        [submit],
    )
    const respondAll = useCallback(
        ({ids, approved}: {ids: string[]; approved: boolean}) => submit(ids, approved),
        [submit],
    )
    return {respondOne, respondAll}
}
