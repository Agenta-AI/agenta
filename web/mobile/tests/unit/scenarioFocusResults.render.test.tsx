// @vitest-environment jsdom
/**
 * The drawer's Results tab: a human evaluator that failed keeps its error (it is not a row nobody
 * filled), and a review whose author is not a member any more still shows its verdict.
 */
import {act} from "react"

import {summarizeEvaluatorResult} from "@agenta/entities/evaluationRun"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("@agenta/entities/shared", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/shared")>()),
    useUserDisplayName: () => null,
}))

import {
    ScenarioFocusResultsTab,
    type ScenarioEvaluatorResult,
} from "@/features/evaluation-run/focus/ScenarioFocusResultsTab"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const result = (patch: Partial<ScenarioEvaluatorResult>): ScenarioEvaluatorResult => ({
    id: "ev",
    name: "Tone",
    summary: summarizeEvaluatorResult([], "done"),
    error: null,
    step: null,
    origin: "auto",
    ...patch,
})

describe("the scenario Results tab", () => {
    it("A failed human evaluator shows its error, not No value yet", () => {
        act(() =>
            root.render(
                <ScenarioFocusResultsTab
                    hasEvaluators
                    onOpenPanel={() => undefined}
                    results={[
                        result({
                            origin: "human",
                            summary: summarizeEvaluatorResult([], "error"),
                            error: "the annotation could not be read",
                        }),
                    ]}
                />,
            ),
        )
        expect(host.textContent).toContain("Error")
        expect(host.textContent).not.toContain("No value yet")
    })

    it("A review whose author does not resolve still shows its verdict", () => {
        act(() =>
            root.render(
                <ScenarioFocusResultsTab
                    hasEvaluators
                    results={[
                        result({
                            summary: summarizeEvaluatorResult(
                                [{name: "success", value: true, kind: "binary"}],
                                "done",
                            ),
                        }),
                    ]}
                    reviews={
                        new Map([
                            [
                                "ev",
                                {
                                    own: null,
                                    all: [
                                        {
                                            id: "r-1",
                                            verdict: "disagree",
                                            authorId: "u-gone",
                                            at: null,
                                        },
                                    ],
                                },
                            ],
                        ])
                    }
                />,
            ),
        )
        // The reviews are in the row's details.
        act(() => (host.querySelector("button[aria-expanded]") as HTMLButtonElement).click())
        expect(host.textContent).toContain("Disagreed")
    })
})
