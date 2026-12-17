// @vitest-environment jsdom
import {act, renderHook} from "@testing-library/react"
import type {UIMessage} from "ai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useRunResuming} from "@/features/chat/useRunResuming"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const asked: UIMessage[] = [{id: "a", role: "assistant", parts: [{type: "step-start"}]}]
const answered: UIMessage[] = [
    {id: "a", role: "assistant", parts: [{type: "step-start"}, {type: "text", text: "Posted."}]},
]
const show = (waiting: boolean) =>
    renderHook(({now, messages}) => useRunResuming(now, messages), {
        initialProps: {now: waiting, messages: asked},
    })

describe("a replay whose request settles", () => {
    it("keeps reading until the run's words arrive", () => {
        const {result, rerender} = show(true)
        expect(result.current).toBe(false)
        rerender({now: false, messages: asked})
        expect(result.current).toBe(true)
        rerender({now: false, messages: answered})
        expect(result.current).toBe(false)
    })

    it("gives up after a minute", () => {
        const {result, rerender} = show(true)
        rerender({now: false, messages: asked})
        act(() => void vi.advanceTimersByTime(60_000))
        expect(result.current).toBe(false)
    })

    it("says nothing of a run that never asked", () => {
        expect(show(false).result.current).toBe(false)
    })
})
