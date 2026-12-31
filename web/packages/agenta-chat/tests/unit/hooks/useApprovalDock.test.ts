// @vitest-environment jsdom
import {
    ApprovalNotPendingError,
    isApprovalNotResumedError,
    type SessionInteractionRowStates,
} from "@agenta/entities/session"
import {act, renderHook} from "@testing-library/react"
import type {UIMessage} from "ai"
import {describe, expect, it, vi} from "vitest"

import {reconcileInteractionRowStates} from "../../../src/assets/transcriptToMessages"
import {useApprovalDock} from "../../../src/hooks/useApprovalDock"

const gatePart = (approvalId: string, toolName = "send_email") => ({
    type: `tool-${toolName}`,
    state: "approval-requested",
    toolCallId: `${approvalId}-call`,
    input: {gate: approvalId},
    approval: {id: approvalId},
})

const assistantWithGates = (...approvalIds: string[]): UIMessage =>
    ({
        id: "a1",
        role: "assistant",
        parts: approvalIds.map((id) => gatePart(id)),
    }) as unknown as UIMessage

const userTurn: UIMessage = {
    id: "u1",
    role: "user",
    parts: [{type: "text", text: "go"}],
} as UIMessage

const settledAssistant: UIMessage = {
    id: "a1",
    role: "assistant",
    parts: [{type: "text", text: "done"}],
} as UIMessage

const setup = (
    messages: UIMessage[],
    respond = vi.fn().mockResolvedValue(undefined),
    respondAll = vi.fn().mockResolvedValue(undefined),
) => {
    const view = renderHook(
        (props: {messages: UIMessage[]}) =>
            useApprovalDock({messages: props.messages, respond, respondAll}),
        {initialProps: {messages}},
    )
    return {respond, respondAll, ...view}
}

const ids = (approvals: {approvalId: string}[]) => approvals.map((a) => a.approvalId)

describe("useApprovalDock", () => {
    it("lists the paused turn's gates in transcript order", () => {
        const {result} = setup([userTurn, assistantWithGates("g1", "g2", "g3")])
        expect(ids(result.current.approvals)).toEqual(["g1", "g2", "g3"])
        expect(setup([userTurn, settledAssistant]).result.current.approvals).toEqual([])
    })

    it("drops a gate whose continuation reached a terminal record", () => {
        const terminal = {
            ...assistantWithGates("g1"),
            metadata: {
                approvalContinuation: {state: "done", approvalIds: ["g1"]},
            },
        } as UIMessage
        expect(setup([userTurn, terminal]).result.current.approvals).toEqual([])
    })

    it("drops a gate another reader resolved", () => {
        const rows: SessionInteractionRowStates = new Map([
            [
                "g1",
                {
                    token: "g1",
                    kind: "user_approval",
                    status: "resolved",
                    resolution: {verdict: "approved"},
                },
            ],
        ])
        const reconciled = reconcileInteractionRowStates([assistantWithGates("g1")], rows)
        expect(setup(reconciled).result.current.approvals).toEqual([])
    })

    it("keeps an answered gate listed and marks it in flight until the transcript drops it", async () => {
        let accept!: () => void
        const respond = vi.fn(() => new Promise<void>((resolve) => (accept = resolve)))
        const {result, rerender} = setup([assistantWithGates("g1")], respond)

        let done!: Promise<void>
        act(() => {
            done = result.current.respondOne({id: "g1", approved: true, reason: "why"})
        })
        expect(respond).toHaveBeenCalledWith({id: "g1", approved: true, reason: "why"})
        expect(ids(result.current.approvals)).toEqual(["g1"])
        expect(result.current.settledIds.has("g1")).toBe(true)

        await act(async () => {
            accept()
            await done
        })
        rerender({messages: [settledAssistant]})
        expect(result.current.settledIds.size).toBe(0)
    })

    it("rejects when an answer fails and clears the in-flight mark", async () => {
        const respondAll = vi.fn().mockRejectedValue(new Error("Network unavailable"))
        const {result} = setup([assistantWithGates("g1", "g2")], undefined, respondAll)
        await act(async () => {
            await expect(
                result.current.respondAll({ids: ["g1", "g2"], approved: true}),
            ).rejects.toThrow("Network unavailable")
        })
        expect(respondAll).toHaveBeenCalledWith({ids: ["g1", "g2"], approved: true})
        expect(result.current.settledIds.size).toBe(0)
    })
})

describe("an answer that is saved but resumes nothing", () => {
    const saved = {durable: true, recoverable: true}

    it("rejects one answer and a batch, and clears the in-flight marks", async () => {
        const {result} = setup(
            [assistantWithGates("g1", "g2")],
            vi.fn().mockResolvedValue(saved),
            vi.fn().mockResolvedValue(saved),
        )
        await act(async () => {
            await expect(result.current.respondOne({id: "g1", approved: true})).rejects.toSatisfy(
                isApprovalNotResumedError,
            )
            await expect(
                result.current.respondAll({ids: ["g1", "g2"], approved: true}),
            ).rejects.toSatisfy(isApprovalNotResumedError)
        })
        expect(result.current.settledIds.size).toBe(0)
    })

    it("lets the next message out without a second answer to the saved gate", async () => {
        const respondAll = vi.fn().mockRejectedValue(new Error("409"))
        const {result} = setup(
            [userTurn, assistantWithGates("g1")],
            vi.fn().mockResolvedValue(saved),
            respondAll,
        )
        expect(result.current.mustQueue()).toBe(false)
        await act(async () => {
            await result.current.respondOne({id: "g1", approved: true}).catch(() => undefined)
        })
        expect(result.current.mustQueue()).toBe(true)
        await act(async () => {
            await expect(result.current.dismiss()).resolves.toBeUndefined()
        })
        expect(respondAll).not.toHaveBeenCalled()
        expect(result.current.dismissedIds).toEqual(new Set(["g1"]))
    })
})

describe("mustQueue", () => {
    const halfApproved = (): UIMessage => {
        const message = assistantWithGates("g1", "g2")
        const [first, ...rest] = message.parts
        const answered = {
            ...first,
            state: "approval-responded",
            approval: {id: "g1", approved: true},
        }
        return {...message, parts: [answered, ...rest]} as UIMessage
    }

    it("is true once one gate of the turn is approved, before and after the transcript has it", async () => {
        const {result, respondAll, rerender} = setup([userTurn, assistantWithGates("g1", "g2")])
        expect(result.current.mustQueue()).toBe(false)
        await act(() => result.current.respondOne({id: "g1", approved: true}))
        expect(result.current.mustQueue()).toBe(true)
        rerender({messages: [userTurn, halfApproved()]})
        expect(result.current.mustQueue()).toBe(true)
        await act(() => result.current.dismiss())
        expect(respondAll).toHaveBeenCalledExactlyOnceWith({ids: ["g2"], approved: false})
    })

    it("is true after a reload of a half approved turn", () => {
        expect(setup([userTurn, halfApproved()]).result.current.mustQueue()).toBe(true)
    })

    it("is false when the other gate was denied, or its approval failed", async () => {
        const denied = setup([userTurn, assistantWithGates("g1", "g2")])
        await act(() => denied.result.current.respondOne({id: "g1", approved: false}))
        expect(denied.result.current.mustQueue()).toBe(false)

        const failed = setup(
            [userTurn, assistantWithGates("g1", "g2")],
            vi.fn().mockRejectedValue(new Error("offline")),
        )
        await act(async () => {
            await failed.result.current
                .respondOne({id: "g1", approved: true})
                .catch(() => undefined)
        })
        expect(failed.result.current.mustQueue()).toBe(false)
    })
})

describe("host-driven dismiss", () => {
    // A chat message sent over a pending approval replaces it: every gate is denied first.
    it("denies every gate of this chat in one write", async () => {
        const {result, respond, respondAll} = setup([userTurn, assistantWithGates("g1", "g2")])
        await act(async () => {
            await result.current.dismiss()
        })
        expect(respondAll).toHaveBeenCalledExactlyOnceWith({ids: ["g1", "g2"], approved: false})
        expect(respond).not.toHaveBeenCalled()
        expect(result.current.settledIds).toEqual(new Set(["g1", "g2"]))
    })

    it("marks the gates dismissed at once, while the denial is still out", () => {
        const respondAll = vi.fn(() => new Promise<void>(() => undefined))
        const {result} = setup(
            [userTurn, assistantWithGates("g1", "g2")],
            undefined,
            respondAll as never,
        )
        act(() => {
            void result.current.dismiss()
        })
        expect(result.current.dismissedIds).toEqual(new Set(["g1", "g2"]))
    })

    it("never marks a gate answered in its own dock as dismissed", async () => {
        const {result} = setup([userTurn, assistantWithGates("g1")])
        await act(async () => {
            await result.current.respondOne({id: "g1", approved: true})
        })
        expect(result.current.dismissedIds.size).toBe(0)
    })

    it("lets the failure through and clears the marks when the denial fails", async () => {
        const respondAll = vi.fn().mockRejectedValue(new Error("offline"))
        const {result} = setup([userTurn, assistantWithGates("g1")], undefined, respondAll)
        await act(async () => {
            await expect(result.current.dismiss()).rejects.toThrow("offline")
        })
        expect(result.current.dismissedIds.size).toBe(0)
        expect(result.current.settledIds.size).toBe(0)
    })

    it("lets a new message through over a gate with no saved row", async () => {
        const respondAll = vi.fn().mockRejectedValue(new ApprovalNotPendingError())
        const {result} = setup([userTurn, assistantWithGates("g1")], undefined, respondAll)
        await act(async () => {
            await expect(result.current.dismiss()).resolves.toBeUndefined()
        })
    })

    it("refuses to steer into a run that will not resume", async () => {
        const respondAll = vi.fn().mockResolvedValue({durable: true, recoverable: true})
        const {result} = setup([userTurn, assistantWithGates("g1")], undefined, respondAll)
        await act(async () => {
            await expect(result.current.dismiss()).rejects.toThrow("didn't resume")
        })
        expect(result.current.settledIds.size).toBe(0)
    })

    it("does nothing when no gate is pending", async () => {
        const {result, respondAll} = setup([userTurn, settledAssistant])
        await act(async () => {
            await result.current.dismiss()
        })
        expect(respondAll).not.toHaveBeenCalled()
    })
})
