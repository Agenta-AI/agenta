// The reader's own chat feedback on one session, read through the app's query cache (which
// logout clears) and keyed by project, user and session.
import {projectIdAtom, userAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {selectAtom} from "jotai/utils"
import {atomFamily} from "jotai-family"
import {atomWithQuery, queryClientAtom} from "jotai-tanstack-query"

import {shouldRequestInstanceOperationAtomFamily} from "../../instance"
import {querySessionChatFeedback} from "../api"
import type {Annotation} from "../core"

/** Saved feedback records by session turn id. */
export type ChatFeedbackRecords = Record<string, Annotation>

export const sessionChatFeedbackQueryKey = (projectId: string, userId: string, sessionId: string) =>
    ["annotation", "chatFeedback", projectId, userId, sessionId] as const

export type SessionChatFeedbackQueryKey = ReturnType<typeof sessionChatFeedbackQueryKey>

const SESSION_CHAT_FEEDBACK_STALE_MS = 60_000

/** Should the chat request feedback? Undefined until known. */
export const shouldRequestChatFeedbackAtom =
    shouldRequestInstanceOperationAtomFamily("query_session_feedback")

/** The query key of the session's feedback for the signed-in person, or null without one. */
export const sessionChatFeedbackQueryKeyAtomFamily = atomFamily((sessionId: string) =>
    atom((get): SessionChatFeedbackQueryKey | null => {
        const projectId = get(projectIdAtom)
        const userId = get(userAtom)?.id
        if (!projectId || !userId || !sessionId) return null
        return sessionChatFeedbackQueryKey(projectId, userId, sessionId)
    }),
)

const sessionChatFeedbackQueryAtomFamily = atomFamily((sessionId: string) =>
    atomWithQuery<ChatFeedbackRecords>((get) => {
        const key = get(sessionChatFeedbackQueryKeyAtomFamily(sessionId))
        const projectId = key?.[2] ?? ""
        return {
            queryKey: key ?? sessionChatFeedbackQueryKey("", "", sessionId),
            queryFn: async ({signal}) => {
                try {
                    const annotations = await querySessionChatFeedback({
                        projectId,
                        sessionId,
                        abortSignal: signal,
                    })
                    const records: ChatFeedbackRecords = {}
                    for (const annotation of annotations) {
                        if (annotation.turn_id) records[annotation.turn_id] = annotation
                    }
                    return records
                } catch (error) {
                    if (!signal.aborted) {
                        console.error("[chatFeedback] could not load the session feedback", error)
                    }
                    throw error
                }
            },
            enabled: key !== null,
            staleTime: SESSION_CHAT_FEEDBACK_STALE_MS,
            refetchOnWindowFocus: false,
            retry: 1,
        }
    }),
)

/** Null until the API is known to serve feedback: enabling a mounted query sends its request twice. */
const servedChatFeedbackQueryAtomFamily = atomFamily((sessionId: string) =>
    atom((get) =>
        get(shouldRequestChatFeedbackAtom)
            ? get(sessionChatFeedbackQueryAtomFamily(sessionId))
            : null,
    ),
)

/** The session's saved feedback by turn id; null until a read for this person succeeds. */
export const sessionChatFeedbackRecordsAtomFamily = atomFamily((sessionId: string) =>
    selectAtom(servedChatFeedbackQueryAtomFamily(sessionId), (query) => query?.data ?? null),
)

/** The session's feedback could not load; a thumb click then loads it again. */
export const sessionChatFeedbackLoadFailedAtomFamily = atomFamily((sessionId: string) =>
    selectAtom(servedChatFeedbackQueryAtomFamily(sessionId), (query) => query?.isError ?? false),
)

/** Load the session's feedback again after a failed load. */
export const refetchSessionChatFeedbackAtom = atom(null, (get, _set, sessionId: string) => {
    void get(servedChatFeedbackQueryAtomFamily(sessionId))?.refetch({cancelRefetch: false})
})

/**
 * Put the record a save confirmed into the cache under the key the save started with. A read
 * still in flight is cancelled first, so it cannot replace the record with an older answer.
 */
export const setSessionChatFeedbackRecordAtom = atom(
    null,
    async (
        get,
        _set,
        {
            queryKey,
            turnId,
            record,
        }: {queryKey: SessionChatFeedbackQueryKey; turnId: string; record: Annotation | null},
    ): Promise<void> => {
        const client = get(queryClientAtom)
        await client.cancelQueries({queryKey, exact: true})
        client.setQueryData<ChatFeedbackRecords>(queryKey, (current) => {
            // Logout cleared the cache: nothing to write into.
            if (!current) return current
            const next = {...current}
            if (record) next[turnId] = record
            else delete next[turnId]
            return next
        })
    },
)
