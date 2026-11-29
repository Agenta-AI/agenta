// @vitest-environment jsdom
/**
 * A stored app call result that is still running (an auto run, another session) reads as running,
 * so the queue waits for its output; the form does not show before the output exists.
 */
import {createElement, type ReactNode} from "react"

import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {renderHook} from "@testing-library/react"
import {describe, expect, it, vi} from "vitest"

vi.mock("@agenta/entities/evaluationRun", async (importOriginal) => {
    const {atom} = await import("jotai")
    const run = atom({data: {data: {steps: [{key: "app", type: "invocation", origin: "auto"}]}}})
    return {
        ...(await importOriginal<typeof import("@agenta/entities/evaluationRun")>()),
        evaluationRunQueryAtomFamily: () => run,
    }
})
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))

import {useScenarioInvocation} from "@/features/annotations/useScenarioInvocation"

const wrapper = ({children}: {children: ReactNode}) =>
    createElement(QueryClientProvider, {client: new QueryClient()}, children)

describe("useScenarioInvocation", () => {
    it.each(["running", "in_progress", "RUNNING"])(
        "reads a stored %s result as running",
        (status) => {
            const {result} = renderHook(
                () => useScenarioInvocation("run-1", {id: "sc-1", invocationStatus: status}),
                {wrapper},
            )
            expect(result.current.running).toBe(true)
            expect(result.current.pending).toBe(false)
        },
    )

    it("reads a finished result as not running", () => {
        const {result} = renderHook(
            () => useScenarioInvocation("run-1", {id: "sc-1", invocationStatus: "success"}),
            {wrapper},
        )
        expect(result.current.running).toBe(false)
    })
})
