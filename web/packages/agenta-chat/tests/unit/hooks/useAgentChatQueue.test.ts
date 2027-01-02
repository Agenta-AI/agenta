// @vitest-environment jsdom
import {act, renderHook, waitFor} from "@testing-library/react"
import type {UIMessage} from "ai"
import {describe, expect, it, vi} from "vitest"

import {
    useAgentChatQueue,
    type QueuedMessage,
    type ServerQueueAdapter,
    type ServerQueueWriteResult,
} from "../../../src/hooks/useAgentChatQueue"
import {SendRefusedError, TRANSPORT_ERROR_MESSAGE} from "../../../src/model/error"

// The pure predicates (`isHitlPending`, `approvalContinuationSettled`) are unit-tested in the
// playground package; these tests cover the HOOK's behavior on top of them: durable admission,
// Steer, the HITL and continuation signals, editing server-held rows, and the send echoes.

const userTurn = (id: string, text: string): UIMessage =>
    ({id, role: "user", parts: [{type: "text", text}]}) as UIMessage

/** An assistant tail paused on a parked client tool (a question form the dock owns). */
const assistantAwaitingQuestion = (id: string): UIMessage =>
    ({
        id,
        role: "assistant",
        parts: [
            {
                type: "tool-__ag__request_input",
                state: "input-available",
                toolCallId: `${id}-question`,
                input: {
                    message: "A few details",
                    requestedSchema: {type: "object", properties: {name: {type: "string"}}},
                },
            },
        ],
    }) as unknown as UIMessage

/** An assistant tail paused on a parked secret request (the secret dock owns it). */
const assistantAwaitingSecret = (id: string): UIMessage =>
    ({
        id,
        role: "assistant",
        parts: [
            {
                type: "tool-request_secret",
                state: "input-available",
                toolCallId: `${id}-secret`,
                input: {name: "Stripe key", env_var: "STRIPE_KEY", reason: "to bill"},
            },
            {type: "data-render", data: {toolCallId: `${id}-secret`, render: {kind: "secret"}}},
        ],
    }) as unknown as UIMessage

/** An assistant tail paused on a HITL tool gate (the dock-actionable state). */
const assistantAwaitingApproval = (id: string): UIMessage =>
    ({
        id,
        role: "assistant",
        parts: [
            {
                type: "tool-send_email",
                state: "approval-requested",
                toolCallId: `${id}-call`,
                input: {to: "a@b.c"},
                approval: {id: `${id}-approval`},
            },
        ],
    }) as unknown as UIMessage

const assistantContinuation = (id: string, state: "running" | "done" | "error"): UIMessage =>
    ({
        ...assistantAwaitingApproval(id),
        metadata: {
            ...(state === "done" ? {recordTerminal: true} : {}),
            approvalContinuation: {
                sourceExecutionId: `${id}-source-execution`,
                executionId: `${id}-continuation-execution`,
                state,
                approvalIds: [`${id}-approval`],
            },
        },
        parts: [
            {
                type: "tool-send_email",
                state: "approval-responded",
                toolCallId: `${id}-call`,
                input: {to: "a@b.c"},
                approval: {id: `${id}-approval`, approved: true},
            },
        ],
    }) as unknown as UIMessage

interface CapturedWatcher {
    onAccepted?: (executionId: string) => void
    onParked?: (inputId: string) => void
    onFailed?: () => void
    onSettled?: () => void
}

const durableServer = (
    admission: "running" | "queued" = "running",
): {server: ServerQueueAdapter; watchers: CapturedWatcher[]} => {
    const watchers: CapturedWatcher[] = []
    const server: ServerQueueAdapter = {
        busy: false,
        queued: [],
        submit: vi.fn(
            (_message: QueuedMessage, _policy: "queue" | "steer", watcher?: CapturedWatcher) => {
                if (watcher) watchers.push(watcher)
                return Promise.resolve(admission)
            },
        ),
        viewSeq: 0,
        remove: vi.fn().mockResolvedValue({outcome: "applied", settledSeq: 0}),
    }
    return {server, watchers}
}

interface HarnessProps {
    messages: UIMessage[]
    stopped: boolean
    continuationExecutionId?: string | null
    /** Defaults to a fresh `durableServer()` held for the whole mount. */
    server?: ServerQueueAdapter
    onSendAccepted?: Parameters<typeof useAgentChatQueue>[0]["onSendAccepted"]
    onSendFailed?: Parameters<typeof useAgentChatQueue>[0]["onSendFailed"]
}

// Echoes live in a per-session store that outlives a mount, so each mount takes its own session.
let sessions = 0

const setup = (initial: HarnessProps) => {
    const fallback = durableServer().server
    const sessionId = `session-${++sessions}`
    const view = renderHook(
        ({server, ...props}: HarnessProps) =>
            useAgentChatQueue({sessionId, ...props, server: server ?? fallback}),
        {initialProps: initial},
    )
    return view
}

const settledEmpty: HarnessProps = {messages: [], stopped: false}

describe("useAgentChatQueue", () => {
    it("hands the primary composer submit and explicit Steer to durable admission", async () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [],
            viewSeq: 0,
            submit: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        }
        const {result} = setup({...settledEmpty, server})

        await act(async () => {
            result.current.submit({text: "wait next"})
            result.current.steer({text: "change direction"})
        })

        expect(server.submit).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({text: "wait next"}),
            "queue",
            expect.anything(),
        )
        expect(server.submit).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({text: "change direction"}),
            "steer",
            expect.anything(),
        )
        // A busy-time queued send shows in the dock at once; the steer never does.
        expect(result.current.queued).toEqual([
            expect.objectContaining({text: "wait next", source: "local", editable: false}),
        ])
    })

    it("shows a steer behind a card dismissal before that dismissal lands", async () => {
        const server: ServerQueueAdapter = {
            busy: false,
            queued: [],
            viewSeq: 0,
            submit: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        }
        const {result} = setup({
            messages: [userTurn("u1", "go"), assistantAwaitingQuestion("a1")],
            stopped: false,
            server,
        })
        let land!: () => void
        const dismissed = new Promise<void>((resolve) => (land = resolve))

        let steering!: Promise<void>
        act(() => {
            steering = result.current.steer({text: "use Gmail instead"}, {after: dismissed})
        })

        expect(result.current.pendingSendRows.map((row) => row.parts)).toEqual([
            [{type: "text", text: "use Gmail instead"}],
        ])
        expect(server.submit).not.toHaveBeenCalled()

        await act(async () => {
            land()
            await steering
        })
        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "use Gmail instead"}),
            "steer",
            expect.anything(),
        )
    })

    it("admits Steer while the run is parked on a client tool, before the snapshot says busy", async () => {
        // A question dismissed from the composer resumes the run server-side, but the parked run
        // reads `idle` and the next poll is seconds out. The transcript already says the turn is
        // parked on us, and the message steering in behind that dismiss rides on it.
        const server: ServerQueueAdapter = {
            busy: false,
            queued: [],
            viewSeq: 0,
            submit: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        }
        const idle = setup({...settledEmpty, server})
        await act(async () => {
            await expect(
                idle.result.current.steer({text: "nothing to steer into"}),
            ).rejects.toThrow("not ready to accept a Steer input")
        })

        const parked = setup({
            messages: [userTurn("u1", "go"), assistantAwaitingQuestion("a1")],
            stopped: false,
            server,
        })
        await act(async () => {
            await parked.result.current.steer({text: "answered in chat instead"})
        })

        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "answered in chat instead"}),
            "steer",
            expect.anything(),
        )
    })

    it.each([
        ["a secret request", assistantAwaitingSecret],
        ["an approval", assistantAwaitingApproval],
    ])("admits Steer while the run is parked on %s", async (_label, parkedTail) => {
        // Every dock is answered by a message typed over it: the host settles the dock first, then
        // steers the message into the resumed run. Queueing it left the dock waiting instead.
        const server: ServerQueueAdapter = {
            busy: false,
            queued: [],
            viewSeq: 0,
            submit: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        }
        const {result} = setup({
            messages: [userTurn("u1", "go"), parkedTail("a1")],
            stopped: false,
            server,
        })

        await act(async () => {
            await result.current.steer({text: "do this instead"})
        })

        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "do this instead"}),
            "steer",
            expect.anything(),
        )
    })

    it("lets the server admit a send from an idle snapshot", async () => {
        const server: ServerQueueAdapter = {
            busy: false,
            queued: [],
            viewSeq: 0,
            submit: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
        }
        const {result} = setup({...settledEmpty, server})

        await act(async () => {
            result.current.submit({text: "server decides"})
        })

        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "server decides"}),
            "queue",
            expect.anything(),
        )
    })

    it("reports a late refusal as failed and an admitted turn as accepted", async () => {
        const onSendFailed = vi.fn()
        const onSendAccepted = vi.fn()
        const server: ServerQueueAdapter = {
            busy: false,
            queued: [],
            viewSeq: 0,
            submit: vi.fn(async (message, _policy, watcher) => {
                if (message.text === "refused") watcher?.onFailed?.()
                else watcher?.onAccepted?.("exec-1")
                return "running" as const
            }),
            remove: vi.fn().mockResolvedValue(undefined),
        }
        const {result} = setup({...settledEmpty, server, onSendFailed, onSendAccepted})

        await act(async () => {
            await result.current.submit({text: "refused"})
        })
        expect(onSendFailed).toHaveBeenCalledOnce()
        expect(onSendAccepted).not.toHaveBeenCalled()

        await act(async () => {
            await result.current.submit({text: "admitted"})
        })
        expect(onSendAccepted).toHaveBeenCalledOnce()
        expect(onSendAccepted.mock.calls[0][0]).toMatchObject({text: "admitted"})
        expect(onSendAccepted.mock.calls[0][1]).toBe("exec-1")
        expect(onSendFailed).toHaveBeenCalledOnce()
    })

    it("reports a parked send as admitted with no execution id", async () => {
        const onSendAccepted = vi.fn()
        const {server, watchers} = durableServer("queued")
        const {result} = setup({...settledEmpty, server, onSendAccepted})

        await act(async () => {
            await result.current.submit({text: "behind the turn"})
        })
        expect(onSendAccepted).not.toHaveBeenCalled()

        await act(async () => watchers[0].onParked?.("input-1"))
        expect(onSendAccepted).toHaveBeenCalledOnce()
        expect(onSendAccepted.mock.calls[0][0]).toMatchObject({text: "behind the turn"})
        expect(onSendAccepted.mock.calls[0][1]).toBeNull()
    })

    it("refuses Steer when the server has no running turn to steer", async () => {
        const {server} = durableServer()
        const {result} = setup({...settledEmpty, server})

        await act(async () => {
            await expect(result.current.steer({text: "too late"})).rejects.toThrow("not ready")
        })

        expect(server.submit).not.toHaveBeenCalled()
    })

    it("hides a removed row at once and keeps it hidden until a later read drops it", async () => {
        const durable = {
            id: "input-1",
            text: "shared",
            source: "server" as const,
            editable: false,
        }
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [durable],
            viewSeq: 1,
            submit: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue({outcome: "applied", settledSeq: 1}),
        }
        const {result, rerender} = setup({...settledEmpty, server})

        expect(result.current.queued).toEqual([durable])
        act(() => result.current.removeQueued("not-held"))
        expect(server.remove).not.toHaveBeenCalled()

        await act(async () => result.current.removeQueued("input-1"))
        expect(server.remove).toHaveBeenCalledWith("input-1")
        expect(result.current.queued).toEqual([])
        // A read that began before the removal still lists the row; it stays hidden.
        rerender({...settledEmpty, server: {...server, viewSeq: 1}})
        expect(result.current.queued).toEqual([])
        rerender({...settledEmpty, server: {...server, queued: [], viewSeq: 2}})
        expect(result.current.queued).toEqual([])
        expect(server.submit).not.toHaveBeenCalled()
    })

    it.each([
        ["failed", "Couldn't remove this message. Try again."],
        ["conflict", "This message is about to run and can't be removed."],
    ] as const)("puts a row whose removal was %s back, with its error", async (outcome, error) => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "input-1", text: "shared", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn().mockResolvedValue({outcome, settledSeq: 1}),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.removeQueued("input-1"))
        await waitFor(() =>
            expect(result.current.queued).toEqual([
                expect.objectContaining({id: "input-1", text: "shared", error}),
            ]),
        )
    })

    it("removes a just-sent row once the server names the input it became", async () => {
        const {server, watchers} = durableServer("queued")
        const busy = {...server, busy: true}
        const {result} = setup({...settledEmpty, server: busy})
        await act(async () => {
            await result.current.submit({text: "never mind"})
        })
        const [row] = result.current.queued
        expect(row).toMatchObject({text: "never mind", source: "local", removable: true})

        act(() => result.current.removeQueued(row.id))
        expect(result.current.queued).toEqual([])
        expect(busy.remove).not.toHaveBeenCalled()

        act(() => watchers[0].onParked?.("input-9"))
        expect(busy.remove).toHaveBeenCalledWith("input-9")
        expect(result.current.queued).toEqual([])
        expect(result.current.pendingSendRows).toEqual([])
    })

    it("moves a Send now row into the transcript at once, and back with an error on failure", async () => {
        let finish!: (result: {
            outcome: "applied" | "failed"
            settledSeq: number
            executionId: string | null
        }) => void
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "input-1", text: "do this first", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            sendNow: vi.fn(
                () =>
                    new Promise<ServerQueueWriteResult & {executionId: string | null}>(
                        (resolve) => (finish = resolve),
                    ),
            ),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.sendQueuedNow?.("input-1"))
        expect(server.sendNow).toHaveBeenCalledWith("input-1")
        expect(result.current.queued).toEqual([])
        expect(echoText(result)).toEqual(["do this first"])

        act(() => finish({outcome: "failed", settledSeq: 1, executionId: null}))
        await waitFor(() =>
            expect(result.current.queued).toEqual([
                expect.objectContaining({
                    id: "input-1",
                    error: "Couldn't send this message now. Try again.",
                }),
            ]),
        )
        expect(echoText(result)).toEqual([])
    })

    it("reports hitlPending while a HITL approval is pending, and still admits through the server", async () => {
        const {server} = durableServer()
        const {result} = setup({
            messages: [userTurn("u1", "go"), assistantAwaitingApproval("a1")],
            stopped: false,
            server,
        })
        expect(result.current.hitlPending).toBe(true)

        await act(async () => {
            await result.current.submit({text: "while paused"})
        })

        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "while paused"}),
            "queue",
            expect.anything(),
        )
    })

    it("a user stop voids hitlPending", () => {
        const {result} = setup({
            messages: [userTurn("u1", "go"), assistantAwaitingApproval("a1")],
            stopped: true,
        })
        expect(result.current.hitlPending).toBe(false)
    })

    it("owns the continuation it started until that execution's terminal record lands", () => {
        const running: HarnessProps = {
            messages: [userTurn("u1", "go"), assistantContinuation("a1", "running")],
            stopped: false,
            continuationExecutionId: "a1-continuation-execution",
        }
        const {result, rerender} = setup(running)
        expect(result.current.ownsContinuation).toBe(true)

        const observer = setup({...running, continuationExecutionId: null})
        expect(observer.result.current.ownsContinuation).toBe(false)

        rerender({
            ...running,
            messages: [userTurn("u1", "go"), assistantContinuation("a1", "done")],
        })
        expect(result.current.ownsContinuation).toBe(false)
    })

    it("hands the stashed composer draft back when an edit is cancelled", () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "one", text: "one", source: "server"}],
            viewSeq: 0,
            submit: vi.fn(),
            remove: vi.fn(),
            edit: vi.fn(),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => {
            result.current.beginEdit("one", "half-typed draft")
        })
        expect(result.current.editingId).toBe("one")
        let restored = ""
        act(() => {
            restored = result.current.cancelEdit()
        })
        expect(restored).toBe("half-typed draft")
        expect(result.current.editingId).toBeNull()
        expect(result.current.queued.map((m) => m.text)).toEqual(["one"])
        expect(server.edit).not.toHaveBeenCalled()
    })

    it("hands the stashed draft back on commit too, and only once", async () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "one", text: "one", source: "server"}],
            viewSeq: 0,
            submit: vi.fn(),
            remove: vi.fn(),
            edit: vi.fn().mockResolvedValue({outcome: "applied", settledSeq: 0}),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => {
            result.current.beginEdit("one", "half-typed draft")
        })
        let restored = ""
        await act(async () => {
            restored = await result.current.commitEdit({text: "one, rewritten"})
        })
        // Committing consumes the composer, so the displaced draft must come back here as well —
        // otherwise typing then editing silently destroys what was typed.
        expect(restored).toBe("half-typed draft")
        expect(server.edit).toHaveBeenCalledWith("one", {text: "one, rewritten"})
        expect(result.current.editingId).toBeNull()
        // A second session with no draft must not resurrect the old one.
        act(() => {
            result.current.beginEdit("one")
        })
        let second = "unset"
        act(() => {
            second = result.current.cancelEdit()
        })
        expect(second).toBe("")
    })

    it("submits a new message when the edited target is no longer server-held", async () => {
        const {server} = durableServer()
        const {result} = setup({...settledEmpty, server: {...server, edit: vi.fn()}})
        act(() => {
            result.current.beginEdit("already-drained", "my displaced draft")
        })
        let restored = ""
        await act(async () => {
            restored = await result.current.commitEdit({text: "one, but better"})
        })
        // Nothing was left to rewrite, so the content becomes a message of its own rather than
        // disappearing.
        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "one, but better"}),
            "queue",
            expect.anything(),
        )
        expect(restored).toBe("my displaced draft")
        expect(result.current.editingId).toBeNull()
    })
})

describe("Send now over a stop that is still pending", () => {
    it("says another message goes first when the server refuses a second Send now", async () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "input-2", text: "second", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            sendNow: vi.fn().mockResolvedValue({outcome: "busy", settledSeq: 1, executionId: null}),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.sendQueuedNow?.("input-2"))
        await waitFor(() =>
            expect(result.current.queued).toEqual([
                expect.objectContaining({
                    id: "input-2",
                    error: "Another message is being sent first. Try again once it starts.",
                }),
            ]),
        )
    })

    it("reports a pending Send now until the server stops listing it, from any tab", async () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [
                {id: "input-1", text: "first", source: "server"},
                {id: "input-2", text: "second", source: "server"},
            ],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            sendNow: vi
                .fn()
                .mockResolvedValue({outcome: "applied", settledSeq: 1, executionId: null}),
        }
        const {result, rerender} = setup({...settledEmpty, server})
        expect(result.current.sendNowPending).toBe(false)
        act(() => result.current.sendQueuedNow?.("input-1"))
        expect(result.current.sendNowPending).toBe(true)
        // The server re-lists it as the steer the stop carries: still hidden, still pending.
        const steered = {
            ...server,
            queued: [{...server.queued[0], policy: "steer" as const}, server.queued[1]],
            viewSeq: 3,
        }
        rerender({...settledEmpty, server: steered})
        expect(result.current.queued.map((row) => row.id)).toEqual(["input-2"])
        expect(result.current.sendNowPending).toBe(true)
        rerender({...settledEmpty, server: {...server, queued: [server.queued[1]], viewSeq: 4}})
        await waitFor(() => expect(result.current.sendNowPending).toBe(false))
    })
})

describe("a steer the transcript took over", () => {
    it("stays out of the dock until the fresh read lands, and comes back if it is still listed", async () => {
        const {server, watchers} = durableServer("queued")
        let landRead!: (seq: number) => void
        const refresh = vi.fn(() => new Promise<number | null>((resolve) => (landRead = resolve)))
        const busy = {...server, busy: true, refresh}
        const {result, rerender} = setup({...settledEmpty, server: busy})
        await act(async () => {
            await result.current.steer({text: "skip that"})
        })
        act(() => watchers[0].onParked?.("input-1"))
        const row: QueuedMessage = {
            id: "input-1",
            text: "skip that",
            source: "server",
            policy: "steer",
        }
        const listing = {...busy, queued: [row], viewSeq: 1}
        rerender({...settledEmpty, server: listing})
        expect(result.current.queued).toEqual([])
        // Its saved row lands while the snapshot is a poll behind: one fresh read, still hidden.
        rerender({...settledEmpty, messages: [userTurn("u1", "skip that")], server: listing})
        expect(refresh).toHaveBeenCalledTimes(1)
        expect(result.current.queued).toEqual([])
        await act(async () => landRead(3))
        // That read still lists it: the turn never consumed it, so it is back and removable.
        rerender({
            ...settledEmpty,
            messages: [userTurn("u1", "skip that")],
            server: {...listing, queued: [row], viewSeq: 3},
        })
        await waitFor(() =>
            expect(result.current.queued.map((item) => item.id)).toEqual(["input-1"]),
        )
    })
})

describe("a queued input that starts on its own", () => {
    it("is not shown in the dock once the listing drops it", () => {
        const row: QueuedMessage = {id: "input-1", text: "next", source: "server"}
        const server = (queued: QueuedMessage[], viewSeq: number): ServerQueueAdapter => ({
            busy: true,
            queued,
            viewSeq,
            submit: vi.fn(),
            remove: vi.fn(),
        })
        const listing = server([row], 1)
        const {result, rerender} = setup({...settledEmpty, server: listing})
        rerender({...settledEmpty, messages: [userTurn("u1", "next")], server: listing})
        rerender({...settledEmpty, messages: [userTurn("u1", "next")], server: server([], 2)})
        expect(result.current.queued).toEqual([])
    })
})

describe("a promoted queued input the listing drops", () => {
    const promoted: QueuedMessage = {
        id: "input-1",
        text: "next",
        source: "server",
        promotedExecutionId: "turn-2",
    }
    const saved = {...userTurn("u2", "next"), metadata: {turnId: "turn-2"}} as UIMessage
    const server = (queued: QueuedMessage[], viewSeq: number): ServerQueueAdapter => ({
        busy: true,
        queued,
        viewSeq,
        submit: vi.fn(),
        remove: vi.fn(),
    })

    it("stays in the dock, button-less, until its own turn's user row lands", () => {
        const {result, rerender} = setup({...settledEmpty, server: server([promoted], 1)})
        rerender({...settledEmpty, server: server([], 2)})
        expect(result.current.queued).toEqual([
            expect.objectContaining({id: "input-1", source: "local", editable: false}),
        ])
        rerender({...settledEmpty, messages: [saved], server: server([], 2)})
        expect(result.current.queued).toEqual([])
    })

    it("is never shown again once its user row has landed", () => {
        const {result, rerender} = setup({...settledEmpty, server: server([promoted], 1)})
        rerender({...settledEmpty, messages: [saved], server: server([promoted], 1)})
        rerender({...settledEmpty, messages: [saved], server: server([], 2)})
        expect(result.current.queued).toEqual([])
    })

    it("lets go after the time limit when the user row never lands", () => {
        vi.useFakeTimers()
        try {
            const {result, rerender} = setup({...settledEmpty, server: server([promoted], 1)})
            rerender({...settledEmpty, server: server([], 2)})
            expect(result.current.queued).toHaveLength(1)
            act(() => void vi.advanceTimersByTime(2_000))
            expect(result.current.queued).toEqual([])
        } finally {
            vi.useRealTimers()
        }
    })

    it("does not hold a steer, which its echo already shows", () => {
        const steer = {...promoted, policy: "steer" as const}
        const {result, rerender} = setup({...settledEmpty, server: server([steer], 1)})
        rerender({...settledEmpty, server: server([], 2)})
        expect(result.current.queued).toEqual([])
    })
})

describe("promoted inputs", () => {
    it("leaves the dock once the transcript holds the turn it started", () => {
        const promoted: QueuedMessage = {
            id: "input-1",
            text: "skip that, say ok",
            source: "server",
            policy: "steer",
            removable: false,
            promotedExecutionId: "turn-2",
        }
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [promoted],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
        }
        const {result, rerender} = setup({...settledEmpty, server})
        // Starting but not yet saved: a recoverable promotion must stay visible.
        expect(result.current.queued.map((row) => row.id)).toEqual(["input-1"])
        const saved = {
            ...userTurn("u2", "skip that, say ok"),
            metadata: {turnId: "turn-2"},
        } as UIMessage
        rerender({...settledEmpty, messages: [saved], server})
        expect(result.current.queued).toEqual([])
    })
})

describe("durable queued edits", () => {
    it("shows the new text and closes at once; a failure keeps the edit on the row", async () => {
        let finish!: (result: {outcome: "applied" | "failed"; settledSeq: number}) => void
        const edit = vi.fn(
            () => new Promise<ServerQueueWriteResult>((resolve) => (finish = resolve)),
        )
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [
                {id: "first", text: "first", source: "server"},
                {id: "selected", text: "old", source: "server"},
            ],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            edit,
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.beginEdit("selected", "original draft"))
        let restored: string | undefined
        await act(async () => {
            restored = await result.current.commitEdit({text: "new"})
        })
        expect(restored).toBe("original draft")
        expect(result.current.editingId).toBeNull()
        expect(result.current.queued.map((row) => row.text)).toEqual(["first", "new"])

        act(() => finish({outcome: "failed", settledSeq: 1}))
        await waitFor(() =>
            expect(result.current.queued[1]).toMatchObject({
                text: "old",
                error: "Your edit wasn't saved. Edit to try again.",
                unsavedEdit: {text: "new"},
            }),
        )
        expect(server.submit).not.toHaveBeenCalled()
        expect(server.remove).not.toHaveBeenCalled()

        // Editing again clears the error and retries the same row.
        act(() => result.current.beginEdit("selected"))
        expect(result.current.queued[1].error).toBeUndefined()
        await act(async () => {
            await result.current.commitEdit({text: "new"})
        })
        expect(edit).toHaveBeenNthCalledWith(2, "selected", {text: "new"})
    })

    it("keeps a row neither sendable nor editable while its edit saves, then sends the new text", async () => {
        let finish!: (result: ServerQueueWriteResult) => void
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "selected", text: "old", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            edit: vi.fn(() => new Promise<ServerQueueWriteResult>((resolve) => (finish = resolve))),
            sendNow: vi
                .fn()
                .mockResolvedValue({outcome: "applied", settledSeq: 2, executionId: null}),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.beginEdit("selected"))
        await act(async () => {
            await result.current.commitEdit({text: "new"})
        })
        expect(result.current.queued[0]).toMatchObject({text: "new", editable: false, saving: true})

        act(() => result.current.sendQueuedNow?.("selected"))
        act(() => result.current.beginEdit("selected"))
        expect(server.sendNow).not.toHaveBeenCalled()
        expect(result.current.editingId).toBeNull()

        act(() => finish({outcome: "applied", settledSeq: 1}))
        await waitFor(() => expect(result.current.queued[0].saving).toBeUndefined())
        act(() => result.current.sendQueuedNow?.("selected"))
        expect(server.sendNow).toHaveBeenCalledWith("selected")
        expect(result.current.pendingSendRows.map((row) => row.parts)).toEqual([
            [{type: "text", text: "new"}],
        ])
    })

    it("ignores Remove while the row's edit saves, so a failed edit keeps its text", async () => {
        let finish!: (result: ServerQueueWriteResult) => void
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "selected", text: "old", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            edit: vi.fn(() => new Promise<ServerQueueWriteResult>((resolve) => (finish = resolve))),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.beginEdit("selected"))
        await act(async () => {
            await result.current.commitEdit({text: "new"})
        })
        act(() => result.current.removeQueued("selected"))
        expect(server.remove).not.toHaveBeenCalled()

        await act(async () => finish({outcome: "failed", settledSeq: 1}))
        expect(result.current.queued[0]).toMatchObject({
            text: "old",
            unsavedEdit: {text: "new"},
        })
    })

    it("keeps a refused edit on a row that is still queued, never in the composer", async () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "selected", text: "old", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            edit: vi.fn().mockResolvedValue({outcome: "conflict", settledSeq: 1}),
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.beginEdit("selected"))
        await act(async () => {
            await result.current.commitEdit({text: "new"})
        })
        await waitFor(() =>
            expect(result.current.queued[0]).toMatchObject({
                text: "old",
                error: "This message is about to run and can't be edited.",
                unsavedEdit: {text: "new"},
            }),
        )
        expect(echoText(result)).toEqual([])
    })
})

it.each([false, true])(
    "does not overwrite a newer edit when an older save settles (failure=%s)",
    async (failure) => {
        let finish!: (result: {outcome: "applied" | "failed"; settledSeq: number}) => void
        const edit = vi.fn(
            () => new Promise<ServerQueueWriteResult>((resolve) => (finish = resolve)),
        )
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [
                {id: "first", text: "old", source: "server"},
                {id: "second", text: "other", source: "server"},
            ],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            edit,
        }
        const {result} = setup({...settledEmpty, server})
        act(() => result.current.beginEdit("first", "original draft"))
        let saving!: Promise<string>
        act(() => {
            saving = result.current.commitEdit({text: "changed"})
        })
        expect(await saving).toBe("original draft")
        act(() => result.current.beginEdit("second", "new draft"))
        await act(async () => finish({outcome: failure ? "failed" : "applied", settledSeq: 1}))
        await waitFor(() => expect(edit).toHaveBeenCalledOnce())
        expect(result.current.editingId).toBe("second")
        let restored = ""
        act(() => {
            restored = result.current.cancelEdit()
        })
        expect(restored).toBe("new draft")
    },
)

// ── Wiring the echo of a durable send ─────────────────────────────────────────────────────────
// Reconciliation itself lives in usePendingSendEchoes and is tested there. These cover only what
// this hook is responsible for: showing the send at once, and routing each server outcome to it.

const echoText = (result: {current: {pendingSendRows: UIMessage[]}}) =>
    result.current.pendingSendRows.map((row) =>
        row.parts.map((part) => ("text" in part ? part.text : "")).join(""),
    )

describe("useAgentChatQueue durable send echoes", () => {
    it("keeps a steer as a transcript echo, never a dock row", async () => {
        // A steer is on its way INTO the running turn. Read as a held message it would flash up
        // in the queue dock between the 202 and the turn saving it as a
        // user row — the very seam the dismiss-then-steer over a parked question sits on.
        const {server, watchers} = durableServer("queued")
        server.busy = true
        const parked: HarnessProps = {
            messages: [userTurn("u1", "go")],
            stopped: false,
            server,
        }
        const {result, rerender} = setup(parked)

        await act(async () => {
            await result.current.steer({text: "answered in chat instead"})
        })
        expect(echoText(result)).toEqual(["answered in chat instead"])

        act(() => watchers[0].onParked?.("input-steer"))
        const steered: QueuedMessage = {
            id: "input-steer",
            text: "answered in chat instead",
            policy: "steer",
            source: "server",
            editable: false,
        }
        rerender({...parked, server: {...server, queued: [steered]}})

        expect(result.current.queued).toEqual([])
        expect(echoText(result)).toEqual(["answered in chat instead"])

        // The run saved it: the real user row retires the echo.
        rerender({
            ...parked,
            messages: [userTurn("u1", "go"), userTurn("u2", "answered in chat instead")],
            server: {...server, queued: []},
        })
        expect(echoText(result)).toEqual([])
    })

    it("shows a parked steer in the dock again once its echo stops covering it", async () => {
        // The turn ended without consuming the input. Hidden forever, the message would be
        // unreachable — no row to remove, send now, or even see.
        const {server, watchers} = durableServer("queued")
        server.busy = true
        const parked: HarnessProps = {
            messages: [userTurn("u1", "go")],
            stopped: false,
            server,
        }
        const {result, rerender} = setup(parked)

        await act(async () => {
            await result.current.steer({text: "answered in chat instead"})
        })
        act(() => watchers[0].onParked?.("input-steer"))
        const steered: QueuedMessage = {
            id: "input-steer",
            text: "answered in chat instead",
            policy: "steer",
            source: "server",
            editable: false,
        }
        const withRow = {...parked, server: {...server, queued: [steered]}}
        rerender(withRow)
        expect(result.current.queued).toEqual([])

        act(() => watchers[0].onSettled?.())
        rerender({...withRow, server: {...server, queued: [steered]}})

        expect(result.current.queued).toEqual([steered])
    })

    it("shows a durable send before the request resolves", async () => {
        let admit!: (value: "running") => void
        const {server} = durableServer()
        server.submit = vi.fn(() => new Promise<"running">((resolve) => (admit = resolve)))
        const {result} = setup({...settledEmpty, server})

        act(() => {
            void result.current.submit({text: "show me now"})
        })

        expect(echoText(result)).toEqual(["show me now"])
        expect(result.current.pendingSendRows[0].role).toBe("user")
        await act(async () => admit("running"))
        expect(echoText(result)).toEqual(["show me now"])
    })

    it("retires it when the transcript adopts the turn the server named", async () => {
        const {server, watchers} = durableServer()
        const props: HarnessProps = {...settledEmpty, server}
        const {result, rerender} = setup(props)

        await act(async () => {
            await result.current.submit({text: "saved soon"})
        })
        await act(async () => watchers[0].onAccepted?.("turn-1"))
        expect(echoText(result)).toEqual(["saved soon"])

        rerender({
            ...props,
            messages: [
                {
                    id: "record-1",
                    role: "user",
                    parts: [{type: "text", text: "saved soon"}],
                    metadata: {turnId: "turn-1"},
                } as unknown as UIMessage,
            ],
        })
        expect(result.current.pendingSendRows).toHaveLength(0)
    })

    it("keeps a parked send until the dock actually lists its durable input", async () => {
        const {server, watchers} = durableServer("queued")
        const props: HarnessProps = {
            ...settledEmpty,
            messages: [userTurn("u1", "go")],
            server,
        }
        const {result, rerender} = setup(props)

        await act(async () => {
            await result.current.submit({text: "behind the turn"})
        })
        await act(async () => watchers[0].onParked?.("input-1"))
        expect(echoText(result)).toEqual(["behind the turn"])

        rerender({
            ...props,
            server: {
                ...server,
                queued: [{id: "input-1", text: "behind the turn", source: "server"}],
            },
        })
        expect(result.current.pendingSendRows).toHaveLength(0)
    })
})

describe("useAgentChatQueue echo settlement", () => {
    it("retires normally when the row lands after the turn settles", async () => {
        const {server, watchers} = durableServer()
        const props: HarnessProps = {...settledEmpty, server}
        const {result, rerender} = setup(props)

        await act(async () => {
            await result.current.submit({text: "late row"})
        })
        await act(async () => watchers[0].onAccepted?.("turn-1"))
        await act(async () => watchers[0].onSettled?.())

        rerender({
            ...props,
            messages: [
                {
                    id: "record-1",
                    role: "user",
                    parts: [{type: "text", text: "late row"}],
                    metadata: {turnId: "turn-1"},
                } as unknown as UIMessage,
            ],
        })
        expect(result.current.pendingSendRows).toHaveLength(0)
    })
})

/** One home for a message that was not sent: `failedSends`, never the rows, the dock or a throw. */
describe("a message that was not sent", () => {
    const refused = new SendRefusedError({
        status: 422,
        statedReason: "That agent has no connection to GitHub.",
        refusalCode: "missing_connection",
    })
    const texts = (result: {current: ReturnType<typeof useAgentChatQueue>}) =>
        result.current.failedSends.map((item) => item.text)

    it.each<[string, unknown, string]>([
        ["the server's reason", refused, "That agent has no connection to GitHub."],
        ["a lost connection", new TypeError("Failed to fetch"), TRANSPORT_ERROR_MESSAGE],
        ["no reason", new Error("boom"), "The message did not reach the agent. Try again."],
    ])("keeps the text with %s", async (_, error, reason) => {
        const {server} = durableServer()
        server.submit = vi.fn().mockRejectedValue(error)
        const onSendFailed = vi.fn()
        const {result} = setup({...settledEmpty, server, onSendFailed})
        await act(() => result.current.submit({text: "hello", executionText: "context, hello"}))

        expect(result.current.failedSends).toMatchObject([
            {text: "hello", executionText: "context, hello", reason: {text: reason}},
        ])
        expect(result.current.pendingSendRows).toEqual([])
        expect(result.current.queued).toEqual([])
        expect(result.current.sendInFlight).toBe(false)
        expect(onSendFailed).toHaveBeenCalledOnce()
    })

    it.each<[string, (watcher: CapturedWatcher) => void]>([
        ["the run refuses it after the answer", (watcher) => watcher.onFailed?.()],
        [
            "its turn ends and never saved it",
            (watcher) => {
                watcher.onAccepted?.("turn-1")
                watcher.onSettled?.()
            },
        ],
    ])("keeps the text when %s", async (_, fail) => {
        const {server, watchers} = durableServer()
        const {result} = setup({...settledEmpty, server})
        await act(() => result.current.submit({text: "late"}))
        await act(async () => fail(watchers[0]))
        expect(texts(result)).toEqual(["late"])
        expect(result.current.pendingSendRows).toEqual([])
    })

    it("brings back a message whose row the count had already retired", async () => {
        const {server, watchers} = durableServer()
        const props: HarnessProps = {...settledEmpty, server}
        const {result, rerender} = setup(props)
        await act(() => result.current.submit({text: "refused late"}))
        rerender({...props, messages: [userTurn("foreign-1", "someone else")]})
        await act(async () => watchers[0].onFailed?.())
        expect(texts(result)).toEqual(["refused late"])
    })

    it("says nothing about a delivered message when its turn settles", async () => {
        const {server, watchers} = durableServer()
        const props: HarnessProps = {...settledEmpty, server}
        const {result, rerender} = setup(props)
        await act(() => result.current.submit({text: "delivered"}))
        await act(async () => watchers[0].onAccepted?.("turn-1"))
        const saved = {...userTurn("record-1", "delivered"), metadata: {turnId: "turn-1"}}
        rerender({...props, messages: [saved]})
        await act(async () => watchers[0].onSettled?.())
        expect(texts(result)).toEqual([])
    })

    it("queues a message in the dock at once, and sends it only after the card dismissal", async () => {
        const {server} = durableServer()
        const {result} = setup({
            messages: [userTurn("u1", "go"), assistantAwaitingQuestion("a1")],
            stopped: false,
            server,
        })
        let land!: () => void
        const dismissed = new Promise<void>((resolve) => (land = resolve))
        let sending!: Promise<void>
        act(() => {
            sending = result.current.submit({text: "then this"}, {after: dismissed})
        })
        expect(result.current.queued).toEqual([expect.objectContaining({text: "then this"})])
        expect(server.submit).not.toHaveBeenCalled()
        await act(async () => {
            land()
            await sending
        })
        expect(server.submit).toHaveBeenCalledWith(
            expect.objectContaining({text: "then this"}),
            "queue",
            expect.anything(),
        )
    })

    it("keeps a steer whose card dismissal failed, and never sent it", async () => {
        const {server} = durableServer()
        const onSendFailed = vi.fn()
        const {result} = setup({
            messages: [userTurn("u1", "go"), assistantAwaitingQuestion("a1")],
            stopped: false,
            server,
            onSendFailed,
        })
        await act(() =>
            result.current.steer(
                {text: "use Gmail instead"},
                {after: Promise.reject(new Error("dismiss failed"))},
            ),
        )
        expect(texts(result)).toEqual(["use Gmail instead"])
        expect(server.submit).not.toHaveBeenCalled()
        expect(onSendFailed).not.toHaveBeenCalled()
    })

    it("keeps an edit that did not save once its queued row is gone, and gives the draft back", async () => {
        const server: ServerQueueAdapter = {
            busy: true,
            queued: [{id: "selected", text: "old", source: "server"}],
            viewSeq: 1,
            submit: vi.fn(),
            remove: vi.fn(),
            edit: vi.fn().mockResolvedValue({outcome: "conflict", settledSeq: 1}),
        }
        const {result, rerender} = setup({...settledEmpty, server})
        act(() => result.current.beginEdit("selected", "draft"))
        rerender({...settledEmpty, server: {...server, queued: []}})
        await act(async () => {
            expect(await result.current.commitEdit({text: "new"})).toBe("draft")
        })
        await waitFor(() => expect(texts(result)).toEqual(["new"]))
        expect(server.submit).not.toHaveBeenCalled()
    })

    it("does not hold back the next message, which retires on its own saved row", async () => {
        const {server, watchers} = durableServer()
        const props: HarnessProps = {...settledEmpty, server}
        const {result, rerender} = setup(props)
        await act(() => result.current.submit({text: "failed"}))
        await act(async () => watchers[0].onFailed?.())
        await act(() => result.current.submit({text: "next"}))
        rerender({...props, messages: [userTurn("u1", "next")]})
        expect(result.current.pendingSendRows).toEqual([])
        expect(texts(result)).toEqual(["failed"])
    })

    it("is still there when the person comes back to the session", async () => {
        const {server, watchers} = durableServer()
        const open = () =>
            renderHook(() => useAgentChatQueue({sessionId: "left", ...settledEmpty, server}))
        const first = open()
        await act(() => first.result.current.submit({text: "left behind"}))
        first.unmount()
        await act(async () => watchers[0].onFailed?.())
        const second = open()
        expect(texts(second.result)).toEqual(["left behind"])
        act(
            () =>
                void second.result.current.takeFailedSend(second.result.current.failedSends[0].id),
        )
    })

    it("hands the message over once, to send it again or to edit it", async () => {
        const {server, watchers} = durableServer()
        const {result} = setup({...settledEmpty, server})
        await act(() => result.current.submit({text: "again"}))
        await act(async () => watchers[0].onFailed?.())
        const {id} = result.current.failedSends[0]
        act(() => expect(result.current.takeFailedSend(id)).toMatchObject({text: "again"}))
        expect(result.current.failedSends).toEqual([])
        expect(result.current.takeFailedSend(id)).toBeNull()
    })
})

describe("the history arriving on open", () => {
    it("makes no second queue read when a read already listed the queue as empty", () => {
        const refresh = vi.fn(() => Promise.resolve<number | null>(1))
        const listedEmpty = {...durableServer().server, refresh, viewSeq: 1}
        const {rerender} = setup({...settledEmpty, server: listedEmpty})
        rerender({
            ...settledEmpty,
            messages: [userTurn("u1", "first"), userTurn("u2", "second")],
            server: listedEmpty,
        })
        expect(refresh).not.toHaveBeenCalled()
    })

    it("still re-reads when a send of this view is parked but not listed yet", async () => {
        const {server, watchers} = durableServer("queued")
        const refresh = vi.fn(() => Promise.resolve<number | null>(2))
        const listedEmpty = {...server, busy: true, refresh, viewSeq: 1}
        const {result, rerender} = setup({...settledEmpty, server: listedEmpty})
        await act(async () => {
            await result.current.steer({text: "skip that"})
        })
        act(() => watchers[0].onParked?.("input-1"))
        rerender({...settledEmpty, messages: [userTurn("u1", "skip that")], server: listedEmpty})
        expect(refresh).toHaveBeenCalledTimes(1)
    })

    it("still re-reads when the history lands before any read has listed the queue", () => {
        const refresh = vi.fn(() => Promise.resolve<number | null>(1))
        const notRead = {...durableServer().server, refresh, viewSeq: 0}
        const {rerender} = setup({...settledEmpty, server: notRead})
        rerender({...settledEmpty, messages: [userTurn("u1", "first")], server: notRead})
        expect(refresh).toHaveBeenCalledTimes(1)
    })
})
