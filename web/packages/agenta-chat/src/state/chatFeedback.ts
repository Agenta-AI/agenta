// The reader's own feedback per session turn. The saved records come from the query cache;
// only the one save in flight per turn is kept here.
import {
    type Annotation,
    type ChatFeedbackRating,
    shouldRequestChatFeedbackAtom,
    createChatFeedback,
    deleteChatFeedback,
    editChatFeedback,
    refetchSessionChatFeedbackAtom,
    sessionChatFeedbackLoadFailedAtomFamily,
    sessionChatFeedbackQueryKeyAtomFamily,
    sessionChatFeedbackRecordsAtomFamily,
    type SessionChatFeedbackQueryKey,
    setSessionChatFeedbackRecordAtom,
} from "@agenta/entities/annotation"
import {projectIdAtom} from "@agenta/shared/state"
import {atom, type Getter, type Setter} from "jotai"
import {selectAtom} from "jotai/utils"
import {atomFamily} from "jotai-family"

export type {ChatFeedbackRating}
export {shouldRequestChatFeedbackAtom, refetchSessionChatFeedbackAtom}

export interface TurnChatFeedback {
    rating: ChatFeedbackRating
    comment: string
}

export interface TurnChatFeedbackState {
    /** The value shown: the save in flight, else the saved record. */
    feedback: TurnChatFeedback | null
    /** The session's feedback has loaded, so a click knows which record it changes. */
    ready: boolean
    /** The session's feedback could not load and nothing is loaded; a click loads it again. */
    loadFailed: boolean
    /** A save of this turn is in flight; no other save starts until it ends. */
    saving: boolean
}

const toValue = (annotation: Annotation | undefined): TurnChatFeedback | null => {
    const outputs = annotation?.data.outputs ?? {}
    const rating = outputs.rating
    if (rating !== "good" && rating !== "bad") return null
    return {rating, comment: typeof outputs.comment === "string" ? outputs.comment : ""}
}

const turnKey = (sessionId: string, turnId: string) => `${sessionId}\u0000${turnId}`

/**
 * The value a save in flight shows; absent when no save runs. Keyed by the session query key
 * (project, user and session) and the turn, so another person in the same tab never sees it.
 */
const pendingAtomFamily = atomFamily((_key: string) =>
    atom<{value: TurnChatFeedback | null} | null>(null),
)

const pendingKey = (queryKey: SessionChatFeedbackQueryKey, turnId: string) =>
    [...queryKey, turnId].join("\u0000")

const sameState = (a: TurnChatFeedbackState, b: TurnChatFeedbackState) =>
    a.ready === b.ready &&
    a.loadFailed === b.loadFailed &&
    a.saving === b.saving &&
    a.feedback?.rating === b.feedback?.rating &&
    a.feedback?.comment === b.feedback?.comment

const turnStateAtomFamily = atomFamily((key: string) => {
    const at = key.indexOf("\u0000")
    const sessionId = key.slice(0, at)
    const turnId = key.slice(at + 1)
    const state = atom((get): TurnChatFeedbackState => {
        const records = get(sessionChatFeedbackRecordsAtomFamily(sessionId))
        const queryKey = get(sessionChatFeedbackQueryKeyAtomFamily(sessionId))
        const pending = queryKey ? get(pendingAtomFamily(pendingKey(queryKey, turnId))) : null
        return {
            feedback: pending ? pending.value : toValue(records?.[turnId]),
            ready: records !== null,
            // A failed refetch over loaded records is not a failed load: a click still saves.
            loadFailed: records === null && get(sessionChatFeedbackLoadFailedAtomFamily(sessionId)),
            saving: pending !== null,
        }
    })
    // Other turns' changes do not re-render this turn's readers.
    return selectAtom(state, (value) => value, sameState)
})

/** One turn's feedback and whether a click on it can save now. */
export const turnChatFeedbackAtom = (sessionId: string, turnId: string) =>
    turnStateAtomFamily(turnKey(sessionId, turnId))

/** Bring the server to `desired` for one turn. Resolves true when it saved. */
const save = async (
    get: Getter,
    set: Setter,
    {
        sessionId,
        turnId,
        desired,
    }: {sessionId: string; turnId: string; desired: TurnChatFeedback | null},
): Promise<boolean> => {
    const records = get(sessionChatFeedbackRecordsAtomFamily(sessionId))
    const queryKey = get(sessionChatFeedbackQueryKeyAtomFamily(sessionId))
    const projectId = get(projectIdAtom)
    // Before the load a click cannot know the saved record.
    if (!records || !queryKey || !projectId) return false
    const pending = pendingAtomFamily(pendingKey(queryKey, turnId))
    // One save per turn at a time.
    if (get(pending)) return false
    const saved = records[turnId]
    set(pending, {value: desired})
    try {
        let record: Annotation | null = null
        if (!desired) {
            if (saved) await deleteChatFeedback({projectId, traceId: saved.trace_id})
        } else if (saved) {
            record = await editChatFeedback({projectId, annotation: saved, value: desired})
        } else {
            const created = await createChatFeedback({
                projectId,
                sessionId,
                turnId,
                value: desired,
            })
            record = {...created, turn_id: turnId}
        }
        await set(setSessionChatFeedbackRecordAtom, {queryKey, turnId, record})
        return true
    } catch (error) {
        console.error("[chatFeedback] could not save the feedback", error)
        return false
    } finally {
        // On failure the turn shows the saved record again.
        set(pending, null)
    }
}

/** A thumb click: the active thumb removes, the other changes the rating, else it creates. */
export const rateTurnAtom = atom(
    null,
    (
        get,
        set,
        {
            sessionId,
            turnId,
            rating,
        }: {sessionId: string; turnId: string; rating: ChatFeedbackRating},
    ): Promise<boolean> => {
        const current = get(turnChatFeedbackAtom(sessionId, turnId)).feedback
        const desired =
            current?.rating === rating ? null : {rating, comment: current?.comment ?? ""}
        return save(get, set, {sessionId, turnId, desired})
    },
)

/** Save a comment on the turn's feedback. Does nothing when the turn has no rating. */
export const commentTurnAtom = atom(
    null,
    (
        get,
        set,
        {sessionId, turnId, comment}: {sessionId: string; turnId: string; comment: string},
    ): Promise<boolean> => {
        const current = get(turnChatFeedbackAtom(sessionId, turnId)).feedback
        if (!current) return Promise.resolve(false)
        return save(get, set, {sessionId, turnId, desired: {...current, comment}})
    },
)
