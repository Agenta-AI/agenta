import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const {respond, transition, readRows} = vi.hoisted(() => ({
    respond: vi.fn(),
    transition: vi.fn(),
    readRows: vi.fn(),
}))
vi.mock("../../src/session/api/api", () => ({
    respondInteraction: respond,
    transitionInteraction: transition,
    resumeSessionContinuation: vi.fn(),
    queryInteractions: readRows,
    isSettledInteractionConflict: () => false,
}))
const ROW = {
    id: "interaction-id",
    token: "token",
    turn_id: "queued-parent",
    status: "pending",
    kind: "client_tool",
    data: {request: {tool_call_id: "questionnaire"}},
}
import {
    isApprovalLostError,
    respondInteractionAnswerAtom,
} from "../../src/session/state/interactionAnswer"
beforeEach(() => {
    readRows.mockReset().mockResolvedValue([ROW])
    respond.mockReset().mockResolvedValue({
        accepted: true,
        execution: {id: "answer-child", state: "pending_delivery"},
    })
    transition.mockReset()
})
it("preserves questionnaire content and stable retry identity without legacy transition", async () => {
    const store = createStore()
    store.set(projectIdAtom, "project-id")
    store.set(queryClientAtom, new QueryClient())
    const resolution = {
        tool_call_id: "questionnaire",
        tool_name: "request_input",
        outcome: "completed",
        output: {action: "accept", content: {goal: "Correctness", unchangedDefault: "yes"}},
    }
    const args = {sessionId: "session-id", toolCallId: "questionnaire", resolution}
    expect(await store.set(respondInteractionAnswerAtom, args)).toEqual({
        durable: true,
        recoverable: false,
        executionId: "answer-child",
    })
    await store.set(respondInteractionAnswerAtom, args)
    expect(respond).toHaveBeenNthCalledWith(1, {
        projectId: "project-id",
        interactionId: "interaction-id",
        answer: resolution,
        expectedExecutionId: "queued-parent",
        idempotencyKey: "client-tool:interaction-id",
    })
    expect(respond.mock.calls[1]).toEqual(respond.mock.calls[0])
    expect(transition).not.toHaveBeenCalled()
})
it("preserves native approval answer and retry identity", async () => {
    const store = createStore()
    store.set(projectIdAtom, "project-id")
    store.set(queryClientAtom, new QueryClient())
    await store.set(respondInteractionAnswerAtom, {
        sessionId: "session-id",
        toolCallId: "questionnaire",
        approved: false,
    })
    expect(respond).toHaveBeenCalledWith(
        expect.objectContaining({
            answer: {approved: false, tool_call_id: "questionnaire"},
            idempotencyKey: "approval:interaction-id:deny",
        }),
    )
})
it("carries the reason of a denial to the agent", async () => {
    const store = createStore()
    store.set(projectIdAtom, "project-id")
    store.set(queryClientAtom, new QueryClient())
    await store.set(respondInteractionAnswerAtom, {
        sessionId: "session-id",
        toolCallId: "questionnaire",
        approved: false,
        message: "Read the agent again.",
    })
    expect(respond).toHaveBeenCalledWith(
        expect.objectContaining({
            answer: {
                approved: false,
                tool_call_id: "questionnaire",
                message: "Read the agent again.",
            },
        }),
    )
})

describe("an answer before its row can be read", () => {
    const answer = () => {
        const store = createStore()
        store.set(projectIdAtom, "project-id")
        store.set(queryClientAtom, new QueryClient())
        return store.set(respondInteractionAnswerAtom, {
            sessionId: "session-id",
            toolCallId: "questionnaire",
            resolution: {outcome: "completed"},
        })
    }

    it("waits for a row that the runner saves late", async () => {
        vi.useFakeTimers()
        try {
            readRows.mockResolvedValue([])
            const sent = answer()
            await vi.advanceTimersByTimeAsync(600)
            expect(respond).not.toHaveBeenCalled()
            readRows.mockResolvedValue([ROW])
            await vi.advanceTimersByTimeAsync(2000)
            await expect(sent).resolves.toMatchObject({durable: true})
        } finally {
            vi.useRealTimers()
        }
    })

    it("says that the request is lost only when the row never comes", async () => {
        vi.useFakeTimers()
        try {
            readRows.mockResolvedValue([])
            const failed = answer().catch((error: unknown) => error)
            await vi.advanceTimersByTimeAsync(5000)
            expect(isApprovalLostError(await failed)).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })

    it("does not take a failed read for a missing row", async () => {
        readRows.mockResolvedValue(null)
        const error = await answer().catch((reason: unknown) => reason)
        expect(error).toBeInstanceOf(Error)
        expect(isApprovalLostError(error)).toBe(false)
    })
})
