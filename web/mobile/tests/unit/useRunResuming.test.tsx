// @vitest-environment jsdom
import {act, renderHook} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useRunResuming} from "@/features/chat/useRunResuming"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const show = (waiting: boolean) =>
    renderHook(({now}) => useRunResuming(now), {initialProps: {now: waiting}})

describe("a replay whose request settles", () => {
    it("reads on for a minute, then lets the verdict stand", () => {
        const {result, rerender} = show(true)
        expect(result.current).toBe(false)
        rerender({now: false})
        expect(result.current).toBe(true)
        act(() => void vi.advanceTimersByTime(60_000))
        expect(result.current).toBe(false)
    })

    it("reads on again after a second request", () => {
        const {result, rerender} = show(true)
        rerender({now: false})
        act(() => void vi.advanceTimersByTime(60_000))
        rerender({now: true})
        rerender({now: false})
        expect(result.current).toBe(true)
    })

    it("says nothing of a run that never asked", () => {
        expect(show(false).result.current).toBe(false)
    })
})
