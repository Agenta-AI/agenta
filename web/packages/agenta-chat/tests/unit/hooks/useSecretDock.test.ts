// @vitest-environment jsdom
import {act, renderHook} from "@testing-library/react"
import type {UIMessage} from "ai"
import {describe, expect, it, vi} from "vitest"

import {useSecretDock} from "../../../src/hooks/useSecretDock"

const secretPart = (overrides: Record<string, unknown> = {}) => ({
    type: "tool-request_secret",
    toolCallId: "call_1",
    state: "input-available",
    input: {name: "Stripe key", env_var: "STRIPE_KEY", reason: "to bill"},
    ...overrides,
})

const renderPart = (toolCallId: string) => ({
    type: "data-render",
    data: {toolCallId, render: {kind: "secret"}},
})

const turn = (...parts: unknown[]): UIMessage[] =>
    [{id: "m1", role: "assistant", parts}] as unknown as UIMessage[]

describe("useSecretDock", () => {
    it("opens on a parked secret request and lists it", () => {
        const {result} = renderHook(() =>
            useSecretDock({messages: turn(secretPart(), renderPart("call_1")), onOutput: vi.fn()}),
        )
        expect(result.current.open).toBe(true)
        expect(result.current.requests.map((meta) => meta.toolCallId)).toEqual(["call_1"])
    })

    it("keeps a shown request that leaves the transcript for a moment", () => {
        const user = {id: "u1", role: "user", parts: [{type: "text", text: "go"}]}
        const parked = turn(secretPart(), renderPart("call_1"))
        const {result, rerender} = renderHook(
            ({messages}: {messages: unknown[]}) =>
                useSecretDock({messages: messages as UIMessage[], onOutput: vi.fn()}),
            {initialProps: {messages: [user, ...parked]}},
        )
        rerender({messages: [user]})
        expect(result.current.requests.map((meta) => meta.toolCallId)).toEqual(["call_1"])
        const output = {status: "cancelled"}
        rerender({messages: [user, ...turn(secretPart({state: "output-available", output}))]})
        expect(result.current.requests).toEqual([])
    })

    it("stays closed while disabled", () => {
        const {result} = renderHook(() =>
            useSecretDock({
                messages: turn(secretPart(), renderPart("call_1")),
                enabled: false,
                onOutput: vi.fn(),
            }),
        )
        expect(result.current.open).toBe(false)
    })
})

describe("host-driven dismiss", () => {
    // A chat message sent over a parked secret request replaces it, as the card's "Not now" would.
    it("settles the request as cancelled and drops it at once, while the write is still out", async () => {
        const onOutput = vi.fn(() => new Promise<boolean>(() => undefined))
        const {result} = renderHook(() =>
            useSecretDock({messages: turn(secretPart(), renderPart("call_1")), onOutput}),
        )

        act(() => {
            void result.current.dismiss()
        })

        expect(onOutput).toHaveBeenCalledExactlyOnceWith({
            toolName: "request_secret",
            toolCallId: "call_1",
            output: {status: "cancelled"},
        })
        expect(result.current.open).toBe(false)
        expect(result.current.requests).toEqual([])
        expect(result.current.settlingIds.has("call_1")).toBe(true)
    })

    it("re-opens the dock and lets the failure through when the write is refused", async () => {
        const onOutput = vi.fn().mockResolvedValue(false)
        const {result} = renderHook(() =>
            useSecretDock({messages: turn(secretPart(), renderPart("call_1")), onOutput}),
        )

        await act(async () => {
            await expect(result.current.dismiss()).rejects.toThrow("couldn't be dismissed")
        })

        expect(result.current.open).toBe(true)
    })
})
