import {act, renderHook} from "@testing-library/react"
import {describe, expect, it, vi} from "vitest"

import {useConnectionDock} from "../../src/hooks/useConnectionDock"

const part = (id: string, settled: boolean) => ({
    type: "tool-request_connection",
    toolCallId: id,
    state: settled ? "output-available" : "input-available",
    input: {integration: id.split("-")[0]},
    ...(settled ? {output: {connected: true}} : {}),
})

const turn = (parts: unknown[]) => [{id: "m1", role: "assistant", parts}] as never

const positions = (requests: {meta: {toolCallId: string}; position: unknown}[]) =>
    requests.map((request) => [request.meta.toolCallId, request.position])

describe("useConnectionDock group scoping", () => {
    it("counts only the parked group, not the turn's earlier connections", () => {
        // The reported bug: 7 settled connect calls already in this turn, 1 pending.
        const parts = [
            ...[
                "github",
                "googlecalendar",
                "googletasks",
                "youtube",
                "gmail-a",
                "gmail-b",
                "gmail-c",
            ].map((k) => part(`${k}-1`, true)),
            part("gmail-live", false),
        ]
        const {result} = renderHook(() => useConnectionDock({messages: turn(parts)}))
        expect(positions(result.current.requests)).toEqual([["gmail-live", {index: 1, total: 1}]])
    })

    it("keeps a settled member of the group as progress", () => {
        const {result, rerender} = renderHook(
            ({parts}: {parts: unknown[]}) => useConnectionDock({messages: turn(parts)}),
            {initialProps: {parts: [part("a", false), part("b", false), part("c", false)]}},
        )
        expect(positions(result.current.requests)).toEqual([
            ["a", {index: 1, total: 3}],
            ["b", {index: 2, total: 3}],
            ["c", {index: 3, total: 3}],
        ])

        rerender({parts: [part("a", true), part("b", false), part("c", false)]})
        expect(positions(result.current.requests)).toEqual([
            ["b", {index: 2, total: 3}],
            ["c", {index: 3, total: 3}],
        ])
    })

    it("routes a gateway target to a provider-key dock, outside the apps' count", () => {
        const gateway = {
            type: "tool-request_connection",
            toolCallId: "llm-1",
            state: "input-available",
            input: {target: {plane: "llm", name: "openai"}},
        }
        const {result} = renderHook(() =>
            useConnectionDock({messages: turn([part("github-1", false), gateway])}),
        )
        expect(result.current.requests.map((request) => request.kind)).toEqual([
            "app",
            "provider-key",
        ])
        expect(result.current.requests[0].position).toEqual({index: 1, total: 1})
    })

    it("keeps an answered request in the list until its transcript row arrives", async () => {
        const onOutput = vi.fn(() => Promise.resolve(true))
        const {result} = renderHook(() =>
            useConnectionDock({messages: turn([part("github-1", false)]), onOutput}),
        )
        await act(async () => {
            await result.current.settle({
                toolName: "request_connection",
                toolCallId: "github-1",
                output: {connected: true},
            })
        })
        // The stack hides an answered dock; the hook only tracks it for the host.
        expect(result.current.requests).toHaveLength(1)
        expect(result.current.settlingIds.has("github-1")).toBe(true)
    })
})

describe("useConnectionDock host-driven dismiss", () => {
    // A chat message sent over the dock replaces the requests. The host settles every parked card
    // through this, exactly as each card's own "Not now" would, before steering the message in.
    it("declines every parked connection once", async () => {
        const onOutput = vi.fn(() => Promise.resolve(true))
        const parts = [part("github-1", false), part("gmail-1", false)]
        const {result} = renderHook(() => useConnectionDock({messages: turn(parts), onOutput}))
        expect(result.current.open).toBe(true)

        await act(async () => {
            await Promise.all([result.current.dismiss(), result.current.dismiss()])
        })

        expect(onOutput).toHaveBeenCalledTimes(2)
        expect(onOutput.mock.calls.map((call) => call[0])).toEqual([
            expect.objectContaining({
                toolCallId: "github-1",
                output: {
                    connected: false,
                    integration: "github",
                    slug: "github",
                    reason: "declined",
                },
            }),
            expect.objectContaining({
                toolCallId: "gmail-1",
                output: {connected: false, integration: "gmail", slug: "gmail", reason: "declined"},
            }),
        ])
        expect([...result.current.settlingIds]).toEqual(["github-1", "gmail-1"])
        // The transcript still holds both calls; the docks do not wait for it.
        expect(result.current.requests).toEqual([])
        expect(result.current.open).toBe(false)
    })

    it("re-opens the dock and lets the failure through when a write does not land", async () => {
        const onOutput = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
        const parts = [part("github-1", false), part("gmail-1", false)]
        const {result} = renderHook(() => useConnectionDock({messages: turn(parts), onOutput}))

        await act(async () => {
            await expect(result.current.dismiss()).rejects.toThrow("couldn't be dismissed")
        })

        expect(result.current.settlingIds.size).toBe(0)
        expect(result.current.requests).toHaveLength(2)
        // The latch let go too: the next attempt goes out again.
        await act(async () => {
            await result.current.dismiss().catch(() => undefined)
        })
        expect(onOutput).toHaveBeenCalledTimes(4)
    })

    it("does nothing at all without a settle channel, leaving the dock open", async () => {
        // `onOutput` is optional, and its absence is a no-op — not a silent success that closes
        // the dock over requests the run is still waiting on.
        const {result} = renderHook(() =>
            useConnectionDock({messages: turn([part("github-1", false)])}),
        )

        await act(async () => {
            await result.current.dismiss()
        })

        expect(result.current.open).toBe(true)
    })

    it("does nothing when nothing is parked", async () => {
        const onOutput = vi.fn()
        const {result} = renderHook(() =>
            useConnectionDock({messages: turn([part("github-1", true)]), onOutput}),
        )

        await act(async () => {
            await result.current.dismiss()
        })

        expect(onOutput).not.toHaveBeenCalled()
        expect(result.current.open).toBe(false)
    })
})
