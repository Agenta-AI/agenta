import {projectIdAtom} from "@agenta/shared/state"
import {createStore} from "jotai"
import {beforeEach, describe, expect, it, vi} from "vitest"

const api = vi.hoisted(() => ({
    createChatFeedback: vi.fn(),
    editChatFeedback: vi.fn(),
    deleteChatFeedback: vi.fn(),
    querySessionChatFeedback: vi.fn(),
}))
vi.mock("@agenta/entities/annotation", () => api)

import {
    commentTurnAtom,
    rateTurnAtom,
    sessionChatFeedbackAtomFamily,
    turnChatFeedbackAtom,
} from "../../../src/state/chatFeedback"

const annotation = (rating: string, comment = "", turnId = "turn-1") => ({
    trace_id: "fb-trace",
    span_id: "fb-span",
    turn_id: turnId,
    data: {outputs: {rating, comment}},
    references: {evaluator: {slug: "chat-feedback"}},
    links: {subject: {trace_id: "run-trace", span_id: "run-span"}},
})

let sessionCount = 0
const setup = () => {
    const store = createStore()
    store.set(projectIdAtom, "project-1")
    const sessionId = `session-${++sessionCount}`
    const turn = () => store.get(turnChatFeedbackAtom(sessionId, "turn-1"))
    const rate = (rating: "good" | "bad") =>
        store.set(rateTurnAtom, {sessionId, turnId: "turn-1", rating})
    const comment = (text: string) =>
        store.set(commentTurnAtom, {sessionId, turnId: "turn-1", comment: text})
    return {store, sessionId, turn, rate, comment}
}

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset()
    api.querySessionChatFeedback.mockResolvedValue([])
})

describe("chat feedback state", () => {
    it("loads the session's saved feedback once on mount", async () => {
        api.querySessionChatFeedback.mockResolvedValue([annotation("bad", "Too many tools.")])
        const {store, sessionId, turn} = setup()
        const unsub = store.sub(sessionChatFeedbackAtomFamily(sessionId), () => {})
        await vi.waitFor(() => expect(turn()).toEqual({rating: "bad", comment: "Too many tools."}))
        unsub()
        store.sub(sessionChatFeedbackAtomFamily(sessionId), () => {})
        expect(api.querySessionChatFeedback).toHaveBeenCalledTimes(1)
        expect(api.querySessionChatFeedback).toHaveBeenCalledWith({
            projectId: "project-1",
            sessionId,
        })
    })

    it("creates the feedback at once and saves it", async () => {
        api.createChatFeedback.mockResolvedValue(annotation("good"))
        const {sessionId, turn, rate} = setup()
        const saving = rate("good")
        expect(turn()).toEqual({rating: "good", comment: ""})
        expect(await saving).toBe(true)
        expect(api.createChatFeedback).toHaveBeenCalledWith({
            projectId: "project-1",
            sessionId,
            turnId: "turn-1",
            value: {rating: "good", comment: ""},
        })
    })

    it("changes the rating of the same record and keeps the comment", async () => {
        api.createChatFeedback.mockResolvedValue(annotation("bad", "Too many tools."))
        api.editChatFeedback.mockImplementation(async ({annotation: saved, value}) => ({
            ...saved,
            data: {outputs: value},
        }))
        const {turn, rate, comment} = setup()
        await rate("bad")
        await comment("Too many tools.")
        expect(await rate("good")).toBe(true)
        expect(turn()).toEqual({rating: "good", comment: "Too many tools."})
        expect(api.createChatFeedback).toHaveBeenCalledTimes(1)
        const last = api.editChatFeedback.mock.calls.at(-1)![0]
        expect(last.annotation.trace_id).toBe("fb-trace")
        expect(last.value).toEqual({rating: "good", comment: "Too many tools."})
    })

    it("saves a comment sent while the rating is still being created on that record", async () => {
        let finishCreate: (value: unknown) => void = () => {}
        api.createChatFeedback.mockReturnValue(new Promise((resolve) => (finishCreate = resolve)))
        api.editChatFeedback.mockImplementation(async ({annotation: saved, value}) => ({
            ...saved,
            data: {outputs: value},
        }))
        const {turn, rate, comment} = setup()
        const rating = rate("bad")
        const commenting = comment("I asked for one tool.")
        expect(turn()).toEqual({rating: "bad", comment: "I asked for one tool."})
        finishCreate(annotation("bad"))
        expect(await rating).toBe(true)
        expect(await commenting).toBe(true)
        expect(api.createChatFeedback).toHaveBeenCalledTimes(1)
        expect(api.editChatFeedback.mock.calls[0][0].value).toEqual({
            rating: "bad",
            comment: "I asked for one tool.",
        })
    })

    it("deletes the feedback on a click on the active thumb", async () => {
        api.createChatFeedback.mockResolvedValue(annotation("bad"))
        const {turn, rate} = setup()
        await rate("bad")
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

    it("goes back to the saved rating when a change fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        api.createChatFeedback.mockResolvedValue(annotation("bad", "Too many tools."))
        api.editChatFeedback.mockRejectedValue(new Error("500"))
        const {turn, rate} = setup()
        await rate("bad")
        expect(await rate("good")).toBe(false)
        expect(turn()).toEqual({rating: "bad", comment: "Too many tools."})
    })

    it("keeps the feedback when a delete fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        api.createChatFeedback.mockResolvedValue(annotation("good"))
        api.deleteChatFeedback.mockRejectedValue(new Error("500"))
        const {turn, rate} = setup()
        await rate("good")
        expect(await rate("good")).toBe(false)
        expect(turn()).toEqual({rating: "good", comment: ""})
    })
})
