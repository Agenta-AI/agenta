// @vitest-environment jsdom
/** The run's clock: it counts the agent's work and never a wait on the reader. */
import {act, renderHook} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

import {useRunClock, type RunClockInput} from "../../../src/transcript/useRunClock"

const NOW = Date.parse("2026-09-21T11:25:03Z")
const LONG_AGO = "2026-09-21T10:00:00Z"
const WHOLE_SPAN_MS = (85 * 60 + 9) * 1000

const RUN: RunClockInput = {
    clockId: "r1",
    open: true,
    parked: false,
    hasSteps: true,
    hadGate: false,
    streamedHere: true,
}

const clock = (store = createStore()) => {
    const hook = renderHook((input: RunClockInput) => useRunClock(input), {
        initialProps: RUN,
        wrapper: ({children}) => <Provider store={store}>{children}</Provider>,
    })
    return {
        seconds: () =>
            hook.result.current === null ? null : Math.round(hook.result.current / 1000),
        set: (input: Partial<RunClockInput>) => hook.rerender({...RUN, ...input}),
        pass: (seconds: number) => act(() => void vi.advanceTimersByTime(seconds * 1000)),
        unmount: hook.unmount,
    }
}

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
})
afterEach(() => void vi.useRealTimers())

it("counts a run this tab streams, and holds its time once it is over", () => {
    const run = clock()
    run.pass(3)
    expect(run.seconds()).toBe(3)
    run.set({open: false})
    run.pass(60)
    expect(run.seconds()).toBe(3)
})

it("counts from the run's start when the tab met it mid-flight", () => {
    const run = clock()
    run.set({clockId: "met", streamedHere: false, sessionTurnStartedAt: "2026-09-21T11:24:23Z"})
    run.pass(1)
    expect(run.seconds()).toBe(41)
})

// #7445: "Worked for 85 m 9 s" counted the wait for an approval.
it("does not count the wait for an approval", () => {
    const run = clock()
    run.pass(3)
    run.set({parked: true})
    run.pass(85 * 60)
    run.set({parked: false})
    run.pass(6)
    run.set({open: false, hadGate: true, sessionTurnDurationMs: WHOLE_SPAN_MS})
    expect(run.seconds()).toBe(9)
})

it.each([
    ["a gated run nobody clocked has no time", {hadGate: true}, null],
    ["an ungated one uses the server's", {hadGate: false}, 85 * 60 + 9],
])("in history, %s", (_name, input, expected) => {
    const run = clock()
    run.set({clockId: "old", open: false, sessionTurnDurationMs: WHOLE_SPAN_MS, ...input})
    expect(run.seconds()).toBe(expected)
})

it("drops the server's start when the approval shows up after it", () => {
    const run = clock()
    run.set({clockId: "late", streamedHere: false, sessionTurnStartedAt: LONG_AGO})
    run.pass(6)
    run.set({clockId: "late", open: false, hadGate: true, sessionTurnDurationMs: WHOLE_SPAN_MS})
    expect(run.seconds()).toBeNull()
})

it("drops a clock that missed an approval while the turn was off screen", () => {
    const store = createStore()
    const first = clock(store)
    first.pass(3)
    first.unmount()
    vi.advanceTimersByTime(85 * 60 * 1000)
    const back = clock(store)
    back.set({hadGate: true})
    back.pass(6)
    back.set({hadGate: true, open: false})
    expect(back.seconds()).toBeNull()
})
