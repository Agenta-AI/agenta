// @vitest-environment jsdom
/**
 * "Run now" from a page: a new session with the automation's message. An open automation reads why
 * it cannot run before the press; a menu row says it in a toast.
 */
import type {Automation} from "@agenta/automation-ui"
import {act, renderHook} from "@testing-library/react"
import {beforeEach, describe, expect, it, vi} from "vitest"

const startTask = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => ({show: vi.fn(), dismiss: vi.fn()}))
vi.mock("@/features/chat/useStartTaskSession", () => ({useStartTaskSession: () => startTask}))
vi.mock("@/features/automations/runNowText", () => ({
    runNowText: async () => "Summarize yesterday's tickets",
}))
vi.mock("@agenta/ui/pane", () => ({usePaneToast: () => toast}))

import {
    useAutomationRunNow,
    useStartAutomationRun,
} from "@/features/automations/useAutomationRunNow"

const automation = (overrides: Record<string, unknown> = {}) =>
    ({
        id: "sch-1",
        kind: "schedule",
        agentId: "agent-1",
        raw: {data: {inputs_fields: {message: "Summarize yesterday's tickets"}}},
        ...overrides,
    }) as unknown as Automation

beforeEach(() => {
    startTask.mockReset()
    toast.show.mockReset()
})

describe("Run now of an open automation", () => {
    const open = (saved: Automation, dirty = false) =>
        renderHook(() => useAutomationRunNow(saved, "/w/ws/p/pr", {dirty})).result

    it("starts a session with the message", async () => {
        const result = open(automation())
        expect(result.current.blockedText).toBeUndefined()
        await act(() => result.current.run())
        expect(startTask).toHaveBeenCalledWith("agent-1", "Summarize yesterday's tickets")
    })

    it("says why it cannot run, and starts nothing", async () => {
        const unsaved = open(automation(), true)
        expect(unsaved.current.blockedText).toContain("Save your changes first")
        await act(() => unsaved.current.run())
        expect(open(automation({raw: {data: {inputs_fields: {}}}})).current.blockedText).toBe(
            "Add an instruction to test this automation",
        )
        expect(startTask).not.toHaveBeenCalled()
    })
})

describe("Run now of a list row", () => {
    it("starts one session for two quick presses", async () => {
        const {result} = renderHook(() => useStartAutomationRun("/w/ws/p/pr"))
        await act(async () => {
            void result.current.start(automation())
            void result.current.start(automation())
        })
        expect(startTask).toHaveBeenCalledTimes(1)
    })

    it("names the row and the reason in a toast", async () => {
        const {result} = renderHook(() => useStartAutomationRun("/w/ws/p/pr"))
        await act(() => result.current.start(automation({agentId: null, name: "Weekday digest"})))
        expect(startTask).not.toHaveBeenCalled()
        expect(toast.show).toHaveBeenCalledWith({
            kind: "error",
            text: "Weekday digest needs an agent to run.",
        })
    })
})
