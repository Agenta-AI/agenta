// @vitest-environment jsdom
/**
 * Next on the last loaded scenario reads one more page and moves once it arrives. The user can
 * edit while the page loads, so the move asks `beforeStep` again: edits made meanwhile are not
 * lost to a move nobody confirmed.
 */
import {act, renderHook} from "@testing-library/react"
import {describe, expect, it, vi} from "vitest"

import {useScenarioStepper} from "@/features/evaluation-run/focus/useScenarioStepper"
import type {ScenarioRow} from "@/features/evaluation-run/scenarios/scenarioColumns"

const row = (id: string) => ({scenario: {id}}) as unknown as ScenarioRow

describe("the scenario stepper", () => {
    it("asks beforeStep again when the next page arrives, and stays when it says no", async () => {
        const setScenarioId = vi.fn()
        const loadMore = vi.fn()
        // The first ask passes (nothing to save yet); later asks hold the move (edits wait).
        let allow = true
        const beforeStep = vi.fn((go: () => void) => (allow ? go() : undefined))
        const {result, rerender} = renderHook(
            ({rows, hasMore}: {rows: ScenarioRow[]; hasMore: boolean}) =>
                useScenarioStepper({
                    rows,
                    scenarioId: "sc-1",
                    setScenarioId,
                    hasMore,
                    loadMore,
                    loadMoreError: null,
                    beforeStep,
                }),
            {initialProps: {rows: [row("sc-1")], hasMore: true}},
        )

        act(() => result.current.onNext())
        expect(beforeStep).toHaveBeenCalledTimes(1)
        expect(loadMore).toHaveBeenCalledTimes(1)
        expect(setScenarioId).not.toHaveBeenCalled()

        // The user edits while the page loads; then the page arrives.
        allow = false
        await act(async () => rerender({rows: [row("sc-1"), row("sc-2")], hasMore: false}))
        expect(beforeStep).toHaveBeenCalledTimes(2)
        expect(setScenarioId).not.toHaveBeenCalled()

        // The user confirms the held move.
        act(() => (beforeStep.mock.calls[1][0] as () => void)())
        expect(setScenarioId).toHaveBeenCalledWith("sc-2")
    })
})
