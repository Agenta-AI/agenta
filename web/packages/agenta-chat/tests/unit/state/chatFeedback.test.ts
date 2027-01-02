import {projectIdAtom} from "@agenta/shared/state"
import {createStore} from "jotai"
import {beforeEach, describe, expect, it, vi} from "vitest"

const api = vi.hoisted(() => ({
    createChatFeedback: vi.fn(),
    editChatFeedback: vi.fn(),
    deleteChatFeedback: vi.fn(),
}))

// The query cache stands in as one records map per key (project left out): null until loaded.

vi.mock("@agenta/entities/annotation", async () => {
    const {atom} = await import("jotai")
    const {atomFamily} = await import("jotai-family")
    const userAtom = atom("user-a")
    const recordsAtom = atom<Record<string, Record<string, unknown> | null>>({})
    const loadFailedAtom = atom(false)
    const keyAtomFamily = atomFamily((sessionId: string) =>
        atom((get) => ["chatFeedback", get(userAtom), sessionId] as const),
    )
    return {
        ...api,
        shouldRequestChatFeedbackAtom: atom(true),
        testUserAtom: userAtom,
        testRecordsAtom: recordsAtom,
        testLoadFailedAtom: loadFailedAtom,
        sessionChatFeedbackLoadFailedAtomFamily: () => loadFailedAtom,
        refetchSessionChatFeedbackAtom: atom(null, () => {}),
        sessionChatFeedbackQueryKeyAtomFamily: keyAtomFamily,
        sessionChatFeedbackRecordsAtomFamily: atomFamily((sessionId: string) =>
            atom((get) => get(recordsAtom)[get(keyAtomFamily(sessionId)).join("|")] ?? null),
        ),
        setSessionChatFeedbackRecordAtom: atom(
            null,
            async (
                _get,
                set,
                {queryKey, turnId, record}: {queryKey: string[]; turnId: string; record: unknown},
            ) => {
                set(recordsAtom, (all) => {
                    const current = all[queryKey.join("|")]
                    if (!current) return all
                    const next = {...current}
                    if (record) next[turnId] = record
                    else delete next[turnId]
                    return {...all, [queryKey.join("|")]: next}
                })
            },
        ),
    }
})

import * as annotation from "@agenta/entities/annotation"

import {commentTurnAtom, rateTurnAtom, turnChatFeedbackAtom} from "../../../src/state/chatFeedback"

const mocked = annotation as unknown as {
    testUserAtom: import("jotai").PrimitiveAtom<string>
    testRecordsAtom: import("jotai").PrimitiveAtom<Record<string, Record<string, unknown> | null>>
    testLoadFailedAtom: import("jotai").PrimitiveAtom<boolean>
}

const record = (rating: string, comment = "", turnId = "turn-1") => ({
    trace_id: "fb-trace",
    span_id: "fb-span",
    turn_id: turnId,
    data: {outputs: {rating, comment}},
    references: {evaluator: {slug: "chat-feedback"}},
    links: {subject: {trace_id: "run-trace", span_id: "run-span"}},
})

const setup = ({loaded = {}}: {loaded?: Record<string, unknown> | null} = {}) => {
    const store = createStore()
    store.set(projectIdAtom, "project-1")
    const sessionId = "session-1"
    const load = (user: string, records: Record<string, unknown> | null) =>
        store.set(mocked.testRecordsAtom, (all) => ({
            ...all,
            [`chatFeedback|${user}|${sessionId}`]: records,
        }))
    if (loaded) load("user-a", loaded)
    const state = () => store.get(turnChatFeedbackAtom(sessionId, "turn-1"))
    const turn = () => state().feedback
    const rate = (rating: "good" | "bad") =>
        store.set(rateTurnAtom, {sessionId, turnId: "turn-1", rating})
    const comment = (text: string) =>
        store.set(commentTurnAtom, {sessionId, turnId: "turn-1", comment: text})
    return {store, sessionId, state, turn, rate, comment, load}
}

const deferred = <T>() => {
    let resolve: (value: T) => void = () => {}
    let reject: (error: unknown) => void = () => {}
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return {promise, resolve, reject}
}

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset()
    vi.restoreAllMocks()
})

describe("chat feedback state", () => {
    it("shows the saved feedback once the session has loaded", () => {
        const {state} = setup({loaded: {"turn-1": record("bad", "Too many tools.")}})
        expect(state()).toEqual({
            feedback: {rating: "bad", comment: "Too many tools."},
            ready: true,
            loadFailed: false,
            saving: false,
        })
    })

    it("is not ready and saves nothing before the session's feedback loads", async () => {
        const {state, rate} = setup({loaded: null})
        expect(state().ready).toBe(false)
        expect(await rate("good")).toBe(false)
        expect(api.createChatFeedback).not.toHaveBeenCalled()
        expect(state().feedback).toBeNull()
    })

    it("reports a failed load, so a click can load the feedback again", () => {
        const {store, state} = setup({loaded: null})
        store.set(mocked.testLoadFailedAtom, true)
        expect(state()).toEqual({feedback: null, ready: false, loadFailed: true, saving: false})
    })

    it("still saves on a click when a background refetch fails over loaded feedback", async () => {
        api.editChatFeedback.mockImplementation(async ({annotation: saved, value}) => ({
            ...saved,
            data: {outputs: value},
        }))
        const {store, state, rate} = setup({loaded: {"turn-1": record("bad")}})
        // The query keeps the old data and reports an error after a failed refetch.
        store.set(mocked.testLoadFailedAtom, true)
        expect(state()).toMatchObject({ready: true, loadFailed: false})
        expect(await rate("good")).toBe(true)
        expect(api.editChatFeedback).toHaveBeenCalledTimes(1)
    })

    it("creates the feedback at once and saves it", async () => {
        api.createChatFeedback.mockResolvedValue(record("good"))
        const {sessionId, turn, rate} = setup()
        const saving = rate("good")
        expect(turn()).toEqual({rating: "good", comment: ""})
        expect(await saving).toBe(true)
        expect(turn()).toEqual({rating: "good", comment: ""})
        expect(api.createChatFeedback).toHaveBeenCalledWith({
            projectId: "project-1",
            sessionId,
            turnId: "turn-1",
            value: {rating: "good", comment: ""},
        })
    })

    it("changes the rating of the loaded record and keeps the comment", async () => {
        api.editChatFeedback.mockImplementation(async ({annotation: saved, value}) => ({
            ...saved,
            data: {outputs: value},
        }))
        const {turn, rate} = setup({loaded: {"turn-1": record("bad", "Too many tools.")}})
        expect(await rate("good")).toBe(true)
        expect(turn()).toEqual({rating: "good", comment: "Too many tools."})
        expect(api.createChatFeedback).not.toHaveBeenCalled()
        const last = api.editChatFeedback.mock.calls.at(-1)![0]
        expect(last.annotation.trace_id).toBe("fb-trace")
        expect(last.value).toEqual({rating: "good", comment: "Too many tools."})
    })

    it("allows one pending save per turn: clicks and comments wait for it", async () => {
        const create = deferred<unknown>()
        api.createChatFeedback.mockReturnValue(create.promise)
        const {state, rate, comment} = setup()
        const rating = rate("bad")
        expect(state()).toEqual({
            feedback: {rating: "bad", comment: ""},
            ready: true,
            loadFailed: false,
            saving: true,
        })
        expect(await rate("good")).toBe(false)
        expect(await comment("I asked for one tool.")).toBe(false)
        create.resolve(record("bad"))
        expect(await rating).toBe(true)
        expect(state().saving).toBe(false)
        expect(api.createChatFeedback).toHaveBeenCalledTimes(1)
        expect(api.editChatFeedback).not.toHaveBeenCalled()

        api.editChatFeedback.mockImplementation(async ({annotation: saved, value}) => ({
            ...saved,
            data: {outputs: value},
        }))
        expect(await comment("I asked for one tool.")).toBe(true)
        expect(state().feedback).toEqual({rating: "bad", comment: "I asked for one tool."})
        expect(api.editChatFeedback.mock.calls[0][0].annotation.trace_id).toBe("fb-trace")
    })

    it("deletes the feedback on a click on the active thumb", async () => {
        const {turn, rate} = setup({loaded: {"turn-1": record("bad")}})
        expect(await rate("bad")).toBe(true)
        expect(turn()).toBeNull()
        expect(api.deleteChatFeedback).toHaveBeenCalledWith({
            projectId: "project-1",
            traceId: "fb-trace",
        })
    })

    it("empties the thumb when the first save fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        api.createChatFeedback.mockRejectedValue(new Error("500"))
        const {turn, rate} = setup()
        const saving = rate("good")
        expect(turn()?.rating).toBe("good")
        expect(await saving).toBe(false)
        expect(turn()).toBeNull()
    })

    it("goes back to the server-confirmed record when a change fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        api.editChatFeedback.mockRejectedValue(new Error("not stored"))
        const {state, rate} = setup({loaded: {"turn-1": record("bad", "Too many tools.")}})
        const saving = rate("good")
        expect(state().feedback?.rating).toBe("good")
        expect(await saving).toBe(false)
        expect(state()).toEqual({
            feedback: {rating: "bad", comment: "Too many tools."},
            ready: true,
            loadFailed: false,
            saving: false,
        })
    })

    it("keeps the feedback when a delete fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        api.deleteChatFeedback.mockRejectedValue(new Error("500"))
        const {turn, rate} = setup({loaded: {"turn-1": record("good")}})
        expect(await rate("good")).toBe(false)
        expect(turn()).toEqual({rating: "good", comment: ""})
    })

    it("does not show one person's feedback to the next person in the tab", () => {
        const {store, state, load} = setup({loaded: {"turn-1": record("bad", "Mine.")}})
        expect(state().feedback?.rating).toBe("bad")
        store.set(mocked.testUserAtom, "user-b")
        expect(state()).toEqual({feedback: null, ready: false, loadFailed: false, saving: false})
        load("user-b", {})
        expect(state()).toEqual({feedback: null, ready: true, loadFailed: false, saving: false})
    })

    it("does not show one person's save in flight to the next person in the tab", async () => {
        const created = deferred<ReturnType<typeof record>>()
        api.createChatFeedback.mockReturnValue(created.promise)
        api.editChatFeedback.mockImplementation(async ({annotation: saved, value}) => ({
            ...saved,
            data: {outputs: value},
        }))
        const {store, state, rate, load} = setup()
        const saving = rate("good")
        expect(state()).toMatchObject({feedback: {rating: "good"}, saving: true})
        store.set(mocked.testUserAtom, "user-b")
        load("user-b", {"turn-1": record("bad")})
        expect(state()).toEqual({
            feedback: {rating: "bad", comment: ""},
            ready: true,
            loadFailed: false,
            saving: false,
        })
        // The first person's save does not lock the turn for the next person.
        expect(await rate("good")).toBe(true)
        created.resolve(record("good"))
        expect(await saving).toBe(true)
    })
})
