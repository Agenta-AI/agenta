// @vitest-environment jsdom
/**
 * The composer's Stop: what it shows while the server decides.
 */
import {act, renderHook} from "@testing-library/react"
import {beforeEach, describe, expect, it, vi} from "vitest"

const cancel = vi.hoisted(() => ({fn: vi.fn()}))
vi.mock("@agenta/entities/session", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    cancelSessionExecution: cancel.fn,
}))
vi.mock("@agenta/chat/state", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getSessionTurnId: () => undefined,
}))

import {useStopRun} from "@/features/chat/useStopRun"

type StopRunInput = Parameters<typeof useStopRun>[0]

const observer = (overrides: Partial<StopRunInput> = {}): StopRunInput => ({
    sessionId: "session-1",
    projectId: "project-1",
    messages: [],
    sessionTurnId: "turn-1",
    stoppingTurnId: null,
    hitlPending: false,
    streamingHere: false,
    working: true,
    stop: vi.fn(),
    voidPendingResume: vi.fn(),
    ...overrides,
})

beforeEach(() => cancel.fn.mockReset())

describe("a request that waits on the reader", () => {
    it("stays open until the server marks its turn stopping", () => {
        const {result} = renderHook(() =>
            // No stop-state read is an input: only a server mark or this tab's Stop is.
            useStopRun(observer({hitlPending: true, working: true})),
        )
        // A slow read is not a stop: the dock must stay, and the transcript must not say Stopping.
        expect(result.current.stopping).toBe(false)
    })

    it("reads as stopping once the server marks its turn", () => {
        const {result} = renderHook(() =>
            useStopRun(observer({hitlPending: true, stoppingTurnId: "turn-1"})),
        )
        expect(result.current.stopping).toBe(true)
    })
})

describe("Stop pressed in a tab that does not stream the run", () => {
    it("keeps Stopping when the server accepts the stop", async () => {
        cancel.fn.mockResolvedValue({
            command: {id: "c1", state: "pending"},
            execution: {id: "turn-1", state: "stopping"},
            accepted: true,
            conflict: false,
        })
        const input = observer()
        const {result} = renderHook(() => useStopRun(input))
        await act(async () => {
            result.current.stopHere()
        })
        expect(result.current.stopping).toBe(true)
    })
})
