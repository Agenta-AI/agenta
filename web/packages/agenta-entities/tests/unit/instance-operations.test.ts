// The real generated client over a stubbed `fetch`, so status codes and the timeout are its own.
import {sessionAtom} from "@agenta/shared/state"
import {focusManager, QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {shouldRequestInstanceOperationAtomFamily} from "../../src/instance"

const SPANS = shouldRequestInstanceOperationAtomFamily("query_spans")
const FEEDBACK = shouldRequestInstanceOperationAtomFamily("query_session_feedback")

const request = vi.fn<typeof fetch>()
const answer =
    (body: unknown, status = 200) =>
    async () =>
        new Response(JSON.stringify(body), {
            status,
            headers: {"Content-Type": "application/json"},
        })
const listed = (...operations: string[]) => answer({count: operations.length, operations})

/** Two tries of at most 5 seconds, a second apart. */
const TWO_TRIES_MS = 11_500

const FAILURES: [string, typeof fetch][] = [
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a server error", answer({detail: "Unavailable"}, 503)],
    ["an answer of another shape", answer({operations: "all"})],
    [
        "a request that never returns",
        (_url, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))
            }),
    ],
    [
        "headers without the rest of the body",
        async (_url, init) =>
            new Response(
                new ReadableStream({
                    start(body) {
                        body.enqueue(new TextEncoder().encode('{"count": 1,'))
                        // As a browser does, an abort ends the body read.
                        init?.signal?.addEventListener("abort", () =>
                            body.error(init.signal?.reason),
                        )
                    },
                }),
                {headers: {"Content-Type": "application/json"}},
            ),
    ],
]

const clients: QueryClient[] = []

const makeStore = (session = true) => {
    const store = createStore()
    const client = new QueryClient()
    // As `QueryClientProvider` does: the client then hears the page focus.
    client.mount()
    clients.push(client)
    store.set(queryClientAtom, client)
    store.set(sessionAtom, session)
    return store
}

beforeEach(() => {
    vi.useFakeTimers()
    request.mockReset()
    vi.stubGlobal("fetch", request)
})

afterEach(() => {
    for (const client of clients.splice(0)) {
        client.unmount()
        client.clear()
    }
    focusManager.setFocused(undefined)
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe("instance operations", () => {
    it("answers per operation from one request, also after every reader left", async () => {
        request.mockImplementation(listed("query_spans"))
        const store = makeStore()
        const stops = [store.sub(SPANS, () => {}), store.sub(FEEDBACK, () => {})]
        expect(store.get(SPANS)).toBeUndefined()
        await vi.advanceTimersByTimeAsync(100)
        expect(store.get(SPANS)).toBe(true)
        expect(store.get(FEEDBACK)).toBe(false)
        for (const stop of stops) stop()
        store.sub(FEEDBACK, () => {})
        await vi.advanceTimersByTimeAsync(100)
        expect(store.get(FEEDBACK)).toBe(false)
        expect(request).toHaveBeenCalledTimes(1)
        expect(String(request.mock.calls[0][0])).toMatch(/\/instance\/operations$/)
    })

    it("requests every operation on an older API without the list, and asks it once", async () => {
        request.mockImplementation(answer({detail: "Not Found"}, 404))
        const store = makeStore()
        const stop = store.sub(FEEDBACK, () => {})
        await vi.advanceTimersByTimeAsync(100)
        expect(store.get(FEEDBACK)).toBe(true)
        stop()
        store.sub(FEEDBACK, () => {})
        await vi.advanceTimersByTimeAsync(100)
        expect(request).toHaveBeenCalledTimes(1)
    })

    it.each(FAILURES)(
        "requests no operation after %s, until the answer on a later focus lists it",
        async (_name, failure) => {
            request.mockImplementation(failure)
            const store = makeStore()
            store.sub(FEEDBACK, () => {})
            await vi.advanceTimersByTimeAsync(TWO_TRIES_MS)
            expect(store.get(FEEDBACK)).toBe(false)
            expect(request).toHaveBeenCalledTimes(2)

            let respond = () => {}
            request.mockImplementation(async () => {
                await new Promise<void>((resolve) => (respond = resolve))
                return listed("query_session_feedback")()
            })
            focusManager.setFocused(false)
            focusManager.setFocused(true)
            await vi.advanceTimersByTimeAsync(100)
            expect(request).toHaveBeenCalledTimes(3)
            expect(store.get(FEEDBACK)).toBe(false)
            respond()
            await vi.advanceTimersByTimeAsync(100)
            expect(store.get(FEEDBACK)).toBe(true)
        },
    )

    it.each(FAILURES)(
        "asks again on a mount after %s: unknown while it asks, then off",
        async (_name, failure) => {
            request.mockImplementation(failure)
            const store = makeStore()
            const stop = store.sub(FEEDBACK, () => {})
            await vi.advanceTimersByTimeAsync(TWO_TRIES_MS)
            stop()
            store.sub(FEEDBACK, () => {})
            await vi.advanceTimersByTimeAsync(100)
            expect(store.get(FEEDBACK)).toBeUndefined()
            await vi.advanceTimersByTimeAsync(TWO_TRIES_MS)
            expect(store.get(FEEDBACK)).toBe(false)
            expect(request).toHaveBeenCalledTimes(4)
        },
    )

    it("asks nothing before sign-in", async () => {
        const store = makeStore(false)
        store.sub(FEEDBACK, () => {})
        await vi.advanceTimersByTimeAsync(100)
        expect(store.get(FEEDBACK)).toBeUndefined()
        expect(request).not.toHaveBeenCalled()
    })
})
