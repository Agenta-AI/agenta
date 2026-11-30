// The reader's own chat feedback per session, keyed by session turn id: loaded once, saved per click.
// Saves of one turn run in order; a failed save falls back to what the server last confirmed.
import {
    type Annotation,
    type ChatFeedbackRating,
    createChatFeedback,
    deleteChatFeedback,
    editChatFeedback,
    querySessionChatFeedback,
} from "@agenta/entities/annotation"
import {projectIdAtom} from "@agenta/shared/state"
import {atom, type Getter, type Setter} from "jotai"
import {atomFamily} from "jotai-family"

export type {ChatFeedbackRating}

export interface TurnChatFeedback {
    rating: ChatFeedbackRating
    comment: string
}

type FeedbackByTurn = Record<string, TurnChatFeedback>

interface SessionFeedbackStore {
    /** The saved record of each turn, as the server last confirmed it. */
    confirmed: Map<string, Annotation>
    /** The last save of each turn: the next one waits for it. */
    chains: Map<string, Promise<unknown>>
    loaded: boolean
}

const stores = new Map<string, SessionFeedbackStore>()
const storeFor = (sessionId: string): SessionFeedbackStore => {
    let store = stores.get(sessionId)
    if (!store) {
        store = {confirmed: new Map(), chains: new Map(), loaded: false}
        stores.set(sessionId, store)
    }
    return store
}

const toValue = (annotation: Annotation): TurnChatFeedback | null => {
    const outputs = annotation.data.outputs ?? {}
    const rating = outputs.rating
    if (rating !== "good" && rating !== "bad") return null
    return {rating, comment: typeof outputs.comment === "string" ? outputs.comment : ""}
}

const valuesAtomFamily = atomFamily((_sessionId: string) => atom<FeedbackByTurn>({}))

const loadSessionFeedback = async (get: Getter, set: Setter, sessionId: string) => {
    const store = storeFor(sessionId)
    const projectId = get(projectIdAtom)
    if (store.loaded || !projectId || !sessionId) return
    store.loaded = true
    try {
        const annotations = await querySessionChatFeedback({projectId, sessionId})
        const loaded: FeedbackByTurn = {}
        for (const annotation of annotations) {
            const turnId = annotation.turn_id
            const value = toValue(annotation)
            // A click made before the load answered is newer than the read.
            if (!turnId || !value || store.chains.has(turnId)) continue
            store.confirmed.set(turnId, annotation)
            loaded[turnId] = value
        }
        set(valuesAtomFamily(sessionId), (current) => ({...loaded, ...current}))
    } catch (error) {
        store.loaded = false
        console.error("[chatFeedback] could not load the session feedback", error)
    }
}

/** The session's feedback by turn id. The first mount loads it. */
export const sessionChatFeedbackAtomFamily = atomFamily((sessionId: string) => {
    const values = valuesAtomFamily(sessionId)
    const loadAtom = atom(
        (get) => get(values),
        (get, set) => loadSessionFeedback(get, set, sessionId),
    )
    loadAtom.onMount = (load) => {
        void load()
    }
    return loadAtom
})

const turnKey = (sessionId: string, turnId: string) => `${sessionId}\u0000${turnId}`

/** One turn's feedback, or null; other turns' changes do not re-render its readers. */
export const turnChatFeedbackAtomFamily = atomFamily((key: string) => {
    const at = key.indexOf("\u0000")
    const sessionId = key.slice(0, at)
    const turnId = key.slice(at + 1)
    return atom((get) => get(sessionChatFeedbackAtomFamily(sessionId))[turnId] ?? null)
})

export const turnChatFeedbackAtom = (sessionId: string, turnId: string) =>
    turnChatFeedbackAtomFamily(turnKey(sessionId, turnId))

const setTurnValue = (
    set: Setter,
    sessionId: string,
    turnId: string,
    value: TurnChatFeedback | null,
) =>
    set(valuesAtomFamily(sessionId), (current) => {
        const next = {...current}
        if (value) next[turnId] = value
        else delete next[turnId]
        return next
    })

/** Bring the server to `desired` for one turn. Resolves true when it saved. */
const save = (
    get: Getter,
    set: Setter,
    {
        sessionId,
        turnId,
        desired,
    }: {sessionId: string; turnId: string; desired: TurnChatFeedback | null},
): Promise<boolean> => {
    const store = storeFor(sessionId)
    const projectId = get(projectIdAtom)
    setTurnValue(set, sessionId, turnId, desired)
    const run = async (): Promise<boolean> => {
        const saved = store.confirmed.get(turnId)
        try {
            if (!projectId) throw new Error("no project")
            if (!desired) {
                if (saved) await deleteChatFeedback({projectId, traceId: saved.trace_id})
                store.confirmed.delete(turnId)
            } else if (saved) {
                store.confirmed.set(
                    turnId,
                    await editChatFeedback({projectId, annotation: saved, value: desired}),
                )
            } else {
                const created = await createChatFeedback({
                    projectId,
                    sessionId,
                    turnId,
                    value: desired,
                })
                store.confirmed.set(turnId, {...created, turn_id: turnId})
            }
            return true
        } catch (error) {
            console.error("[chatFeedback] could not save the feedback", error)
            const confirmed = store.confirmed.get(turnId)
            setTurnValue(set, sessionId, turnId, confirmed ? toValue(confirmed) : null)
            return false
        }
    }
    const previous = store.chains.get(turnId) ?? Promise.resolve()
    const next = previous.then(run)
    store.chains.set(turnId, next)
    return next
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
        const current = get(valuesAtomFamily(sessionId))[turnId]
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
        const current = get(valuesAtomFamily(sessionId))[turnId]
        if (!current) return Promise.resolve(false)
        return save(get, set, {sessionId, turnId, desired: {...current, comment}})
    },
)
