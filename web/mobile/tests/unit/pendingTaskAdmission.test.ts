import {createStore} from "jotai"
import {describe, expect, it, vi} from "vitest"

import {
    failPendingTaskAtom,
    pendingTasksAtom,
    sendPendingTaskAtom,
    stashPendingTaskAtom,
} from "../../src/features/home/pendingTask"

const task = {
    agentId: "agent",
    text: "keep this task",
    parts: [
        {
            type: "file" as const,
            url: "https://files.test/brief.pdf",
            mediaType: "application/pdf",
            filename: "brief.pdf",
        },
    ],
}

describe("mobile Home task admission", () => {
    it("marks a task given up on the checks wait, and sends it without the mark", async () => {
        const store = createStore()
        store.set(stashPendingTaskAtom, {sessionId: "slow", task})
        store.set(failPendingTaskAtom, "slow")
        expect(store.get(pendingTasksAtom).slow).toEqual({
            ...task,
            delivery: "failed",
            waitedOut: true,
        })
        const send = vi.fn().mockResolvedValueOnce(undefined)
        await store.set(sendPendingTaskAtom, {sessionId: "slow", send, retry: true})
        expect(send).toHaveBeenCalledWith({...task, delivery: "sending"})
        expect(store.get(pendingTasksAtom).slow).toBeUndefined()
    })

    it("sends a task that waits as failed only when the person asks", async () => {
        const store = createStore()
        store.set(stashPendingTaskAtom, {sessionId: "one", task: {...task, delivery: "failed"}})
        const send = vi.fn().mockResolvedValue(undefined)
        await store.set(sendPendingTaskAtom, {sessionId: "one", send})
        expect(send).not.toHaveBeenCalled()
        await store.set(sendPendingTaskAtom, {sessionId: "one", send, retry: true})
        expect(send).toHaveBeenCalledWith({...task, delivery: "sending"})
        expect(store.get(pendingTasksAtom).one).toBeUndefined()
    })

    it("deduplicates concurrent mounts while admission is pending", async () => {
        const store = createStore()
        store.set(stashPendingTaskAtom, {sessionId: "one", task})
        let resolve!: () => void
        const send = vi.fn(
            () =>
                new Promise<void>((done) => {
                    resolve = done
                }),
        )
        const first = store.set(sendPendingTaskAtom, {sessionId: "one", send})
        await store.set(sendPendingTaskAtom, {sessionId: "one", send, retry: true})
        expect(send).toHaveBeenCalledOnce()
        resolve()
        await first
        expect(store.get(pendingTasksAtom).one).toBeUndefined()
    })

    it("does not touch a newer task or another session when an old send ends", async () => {
        const store = createStore()
        store.set(stashPendingTaskAtom, {sessionId: "one", task})
        let resolve!: () => void
        const send = vi.fn(() => new Promise<void>((done) => (resolve = done)))
        const pending = store.set(sendPendingTaskAtom, {sessionId: "one", send})
        const newer = {...task, text: "newer"}
        store.set(stashPendingTaskAtom, {sessionId: "one", task: newer})
        store.set(stashPendingTaskAtom, {sessionId: "two", task})
        resolve()
        await pending
        expect(store.get(pendingTasksAtom)).toEqual({one: newer, two: task})
    })
})
