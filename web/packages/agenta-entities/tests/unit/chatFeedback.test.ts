import {projectIdAtom, sessionAtom, userAtom} from "@agenta/shared/state"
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
    fetchInstanceOperations: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", () => ({
    getTracesClient: () => ({
        editSimpleTrace: fern.editSimpleTrace,
        deleteSimpleTrace: fern.deleteSimpleTrace,
        createSimpleTrace: fern.createSimpleTrace,
    }),
    getInstanceClient: () => ({fetchInstanceOperations: fern.fetchInstanceOperations}),
    getSessionsClient: () => ({querySessionFeedback: fern.querySessionFeedback}),
}))

import {
    createChatFeedback,
    deleteChatFeedback,
    editChatFeedback,
    querySessionChatFeedback,
} from "../../src/annotation/api/api"
import type {Annotation} from "../../src/annotation/core"
import {
    shouldRequestChatFeedbackAtom,
    refetchSessionChatFeedbackAtom,
    sessionChatFeedbackLoadFailedAtomFamily,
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
    // An API without the operation list: every feature stays on.
    fern.fetchInstanceOperations.mockRejectedValue({statusCode: 404})
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

// The answer of `POST /simple/traces/` to the chat's request (`links: []`), from the live API.
const createdResponse = {
    count: 1,
    trace: {
        span_id: "a272073758391b82",
        trace_id: "7a3668f0574c4cb89e49f9c089d47dc2",
        origin: "human",
        kind: "adhoc",
        channel: "web",
        data: {outputs: {rating: "bad", comment: ""}},
        references: {
            evaluator: {slug: "chat-feedback", id: "01a22cbb-8267-7993-8451-9c03b42b31b9"},
            evaluator_variant: {slug: "0f96624bf5d5", id: "01a22cbb-826c-78b2-bfbf-12ba70413769"},
            evaluator_revision: {
                version: "1",
                slug: "a9254fcf91a1",
                id: "01a22cbb-828c-7913-b192-0f31a2f7317a",
            },
        },
        links: [
            {
                span_id: "1144a005619f4da5",
                trace_id: "ef5bebf6ef5e960cc42104245fdce0cf",
                attributes: {key: "subject"},
            },
        ],
    },
}

describe("createChatFeedback", () => {
    it("reads the server's subject link list as the keyed links map", async () => {
        fern.createSimpleTrace.mockResolvedValue(createdResponse)
        const created = await createChatFeedback({
            projectId: "p",
            sessionId: "s",
            turnId: "turn-1",
            value: {rating: "bad", comment: ""},
        })
        expect(created.trace_id).toBe("7a3668f0574c4cb89e49f9c089d47dc2")
        expect(created.links?.subject).toEqual({
            span_id: "1144a005619f4da5",
            trace_id: "ef5bebf6ef5e960cc42104245fdce0cf",
            attributes: {key: "subject"},
        })
        expect(fern.createSimpleTrace.mock.calls[0][0].trace.links).toEqual([])
    })
})

describe("editChatFeedback", () => {
    it("sends reference versions back as strings, as the API takes them", async () => {
        fern.createSimpleTrace.mockResolvedValue(createdResponse)
        const created = await createChatFeedback({
            projectId: "p",
            sessionId: "s",
            turnId: "turn-1",
            value: {rating: "bad", comment: ""},
        })
        fern.editSimpleTrace.mockResolvedValue({...createdResponse, links: undefined})
        await editChatFeedback({
            projectId: "p",
            annotation: created,
            value: {rating: "bad", comment: "One tool."},
        })
        const sent = fern.editSimpleTrace.mock.calls[0][0].trace
        expect(sent.references.evaluator_revision.version).toBe("1")
        expect(sent.references.evaluator).toEqual(createdResponse.trace.references.evaluator)
        expect(sent.links.subject.span_id).toBe("1144a005619f4da5")
    })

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

    it("treats a record that never shows up as already gone", async () => {
        vi.useFakeTimers()
        fern.deleteSimpleTrace.mockResolvedValue({count: 0, link: null})
        const deleting = deleteChatFeedback({projectId: "p", traceId: "x"})
        await vi.runAllTimersAsync()
        await expect(deleting).resolves.toBeUndefined()
        expect(fern.deleteSimpleTrace).toHaveBeenCalledTimes(5)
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

    it("throws on an invalid item instead of dropping it", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        fern.querySessionFeedback.mockResolvedValue({
            count: 2,
            annotations: [saved, {trace_id: "x", data: {}}],
        })
        await expect(querySessionChatFeedback({projectId: "p", sessionId: "s"})).rejects.toThrow()
    })

    it("throws when the answer has no annotations list", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        vi.spyOn(console, "warn").mockImplementation(() => {})
        fern.querySessionFeedback.mockResolvedValue({count: 0})
        await expect(querySessionChatFeedback({projectId: "p", sessionId: "s"})).rejects.toThrow()
    })
})

describe("session chat feedback records", () => {
    const user = (id: string) => ({id, uid: id}) as User

    const makeStore = () => {
        const store = createStore()
        const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        store.set(queryClientAtom, client)
        store.set(sessionAtom, true)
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

    it("sends one feedback request once the API says it serves feedback", async () => {
        fern.fetchInstanceOperations.mockResolvedValue({
            count: 1,
            operations: ["query_session_feedback"],
        })
        fern.querySessionFeedback.mockResolvedValue({annotations: [saved]})
        const {store} = makeStore()
        const records = sessionChatFeedbackRecordsAtomFamily("session-once")
        store.sub(records, () => {})
        await vi.waitFor(() => expect(store.get(records)?.["turn-1"]?.trace_id).toBe("fb-trace"))
        const sent = fern.querySessionFeedback.mock.calls.filter(
            ([body]) => body.session_id === "session-once",
        )
        expect(sent).toHaveLength(1)
    })

    it("sends no feedback request when the API does not serve feedback", async () => {
        fern.fetchInstanceOperations.mockResolvedValue({count: 1, operations: ["query_sessions"]})
        const {store} = makeStore()
        store.sub(sessionChatFeedbackRecordsAtomFamily("session-agent-api"), () => {})
        store.sub(shouldRequestChatFeedbackAtom, () => {})
        await vi.waitFor(() => expect(store.get(shouldRequestChatFeedbackAtom)).toBe(false))
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(fern.querySessionFeedback).not.toHaveBeenCalled()
    })

    it("reports a failed load and loads again on request", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        // The query tries once more before it fails; the third read succeeds.
        let reads = 0
        fern.querySessionFeedback.mockImplementation(async ({session_id}) => {
            if (session_id !== "session-reload") throw new Error("500")
            reads += 1
            if (reads <= 2) throw new Error("500")
            return {annotations: [saved]}
        })
        const {store} = makeStore()
        const records = sessionChatFeedbackRecordsAtomFamily("session-reload")
        const failed = sessionChatFeedbackLoadFailedAtomFamily("session-reload")
        store.sub(records, () => {})
        store.sub(failed, () => {})
        await vi.waitFor(() => expect(store.get(failed)).toBe(true), {timeout: 3000})
        store.set(refetchSessionChatFeedbackAtom, "session-reload")
        await vi.waitFor(() => expect(store.get(records)?.["turn-1"]?.trace_id).toBe("fb-trace"))
        expect(store.get(failed)).toBe(false)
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
