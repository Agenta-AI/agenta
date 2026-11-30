import {projectIdAtom, userAtom} from "@agenta/shared/state"
import type {User} from "@agenta/shared/types"
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({
    editSimpleTrace: vi.fn(),
    deleteSimpleTrace: vi.fn(),
    createSimpleTrace: vi.fn(),
    querySessionFeedback: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", () => ({
    getTracesClient: () => ({
        editSimpleTrace: fern.editSimpleTrace,
        deleteSimpleTrace: fern.deleteSimpleTrace,
        createSimpleTrace: fern.createSimpleTrace,
    }),
    getSessionsClient: () => ({querySessionFeedback: fern.querySessionFeedback}),
}))

import {
    deleteChatFeedback,
    editChatFeedback,
    querySessionChatFeedback,
} from "../../src/annotation/api/api"
import type {Annotation} from "../../src/annotation/core"
import {
    sessionChatFeedbackRecordsAtomFamily,
    setSessionChatFeedbackRecordAtom,
    sessionChatFeedbackQueryKey,
} from "../../src/annotation/state/chatFeedback"

const saved = {
    trace_id: "fb-trace",
    span_id: "fb-span",
    turn_id: "turn-1",
    data: {outputs: {rating: "bad", comment: ""}},
    references: {evaluator: {slug: "chat-feedback"}},
    links: {subject: {trace_id: "run-trace", span_id: "run-span"}},
} as Annotation

const stored = (rating: string, comment: string) => ({
    count: 1,
    trace: {...saved, turn_id: undefined, data: {outputs: {rating, comment}}},
})

beforeEach(() => {
    for (const fn of Object.values(fern)) fn.mockReset()
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe("editChatFeedback", () => {
    it("throws when the response does not parse", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        fern.editSimpleTrace.mockResolvedValue({count: "many"})
        await expect(
            editChatFeedback({
                projectId: "p",
                annotation: saved,
                value: {rating: "good", comment: ""},
            }),
        ).rejects.toThrow()
    })

    it("tries again while a just-created feedback is not stored, then succeeds", async () => {
        vi.useFakeTimers()
        fern.editSimpleTrace
            .mockResolvedValueOnce({count: 0, trace: null})
            .mockResolvedValueOnce({count: 0, trace: null})
            .mockResolvedValueOnce(stored("bad", "One tool."))
        const editing = editChatFeedback({
            projectId: "p",
            annotation: saved,
            value: {rating: "bad", comment: "One tool."},
        })
        await vi.runAllTimersAsync()
        const edited = await editing
        expect(fern.editSimpleTrace).toHaveBeenCalledTimes(3)
        expect(edited.data.outputs).toEqual({rating: "bad", comment: "One tool."})
        expect(edited.turn_id).toBe("turn-1")
    })

    it("gives up after about 3 seconds and throws", async () => {
        vi.useFakeTimers()
        fern.editSimpleTrace.mockResolvedValue({count: 0, trace: null})
        const editing = editChatFeedback({
            projectId: "p",
            annotation: saved,
            value: {rating: "good", comment: ""},
        })
        const failed = expect(editing).rejects.toThrow("not stored")
        await vi.runAllTimersAsync()
        await failed
        expect(fern.editSimpleTrace).toHaveBeenCalledTimes(5)
    })
})

describe("deleteChatFeedback", () => {
    it("tries again while nothing was deleted, then succeeds", async () => {
        vi.useFakeTimers()
        fern.deleteSimpleTrace
            .mockResolvedValueOnce({count: 0, link: null})
            .mockResolvedValueOnce({count: 1, link: {trace_id: "fb-trace", span_id: "fb-span"}})
        const deleting = deleteChatFeedback({projectId: "p", traceId: "fb-trace"})
        await vi.runAllTimersAsync()
        await deleting
        expect(fern.deleteSimpleTrace).toHaveBeenCalledTimes(2)
    })

    it("throws when the record never shows up", async () => {
        vi.useFakeTimers()
        fern.deleteSimpleTrace.mockResolvedValue({count: 0, link: null})
        const failed = expect(deleteChatFeedback({projectId: "p", traceId: "x"})).rejects.toThrow(
            "not stored",
        )
        await vi.runAllTimersAsync()
        await failed
    })
})

describe("querySessionChatFeedback", () => {
    it("reads through the Fern sessions client with project_id as a query param", async () => {
        fern.querySessionFeedback.mockResolvedValue({count: 1, annotations: [saved]})
        const annotations = await querySessionChatFeedback({projectId: "p", sessionId: "s"})
        expect(fern.querySessionFeedback).toHaveBeenCalledWith(
            {session_id: "s"},
            {queryParams: {project_id: "p"}, abortSignal: undefined},
        )
        expect(annotations.map((annotation) => annotation.turn_id)).toEqual(["turn-1"])
    })

    it("throws on an answer that does not parse instead of reading it as no feedback", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        fern.querySessionFeedback.mockResolvedValue({annotations: "nope"})
        await expect(querySessionChatFeedback({projectId: "p", sessionId: "s"})).rejects.toThrow()
    })
})

describe("session chat feedback records", () => {
    const user = (id: string) => ({id, uid: id}) as User

    const makeStore = () => {
        const store = createStore()
        const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        store.set(queryClientAtom, client)
        store.set(projectIdAtom, "project-1")
        store.set(userAtom, user("user-a"))
        return {store, client}
    }

    it("stays null until a read succeeds, and logs a failed read", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {})
        fern.querySessionFeedback.mockRejectedValue(new Error("500"))
        const {store} = makeStore()
        const records = sessionChatFeedbackRecordsAtomFamily("session-fail")
        store.sub(records, () => {})
        await vi.waitFor(() => expect(logged).toHaveBeenCalled())
        expect(store.get(records)).toBeNull()
    })

    it("keys the records by user, so the next person never sees the last one's", async () => {
        const {store} = makeStore()
        // The server answers for whoever signed in: only user-a has feedback.
        fern.querySessionFeedback.mockImplementation(async () => ({
            annotations: store.get(userAtom)?.id === "user-a" ? [saved] : [],
        }))
        const records = sessionChatFeedbackRecordsAtomFamily("session-users")
        store.sub(records, () => {})
        await vi.waitFor(() => expect(store.get(records)?.["turn-1"]?.trace_id).toBe("fb-trace"))
        store.set(userAtom, user("user-b"))
        expect(store.get(records)).toBeNull()
        await vi.waitFor(() => expect(store.get(records)).toEqual({}))
    })

    it("writes a confirmed record into the cache, and nothing after logout clears it", async () => {
        fern.querySessionFeedback.mockResolvedValue({annotations: []})
        const {store, client} = makeStore()
        const records = sessionChatFeedbackRecordsAtomFamily("session-write")
        store.sub(records, () => {})
        await vi.waitFor(() => expect(store.get(records)).toEqual({}))
        const queryKey = sessionChatFeedbackQueryKey("project-1", "user-a", "session-write")
        await store.set(setSessionChatFeedbackRecordAtom, {
            queryKey,
            turnId: "turn-1",
            record: saved,
        })
        await vi.waitFor(() => expect(store.get(records)?.["turn-1"]).toEqual(saved))
        client.clear()
        await store.set(setSessionChatFeedbackRecordAtom, {
            queryKey,
            turnId: "turn-1",
            record: saved,
        })
        expect(client.getQueryData(queryKey)).toBeUndefined()
    })
})
