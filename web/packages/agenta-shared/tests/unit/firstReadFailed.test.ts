import {QueryClient, QueryObserver} from "@tanstack/react-query"
import {afterEach, describe, expect, it} from "vitest"

import {firstReadFailed} from "../../src/utils"

const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
afterEach(() => client.clear())

describe("firstReadFailed", () => {
    it("holds while Retry runs, and ends with the data", async () => {
        const answers = [
            () => Promise.reject(new Error("500")),
            () => Promise.resolve("data"),
            () => Promise.reject(new Error("500")),
        ]
        const observer = new QueryObserver<string>(client, {
            queryKey: ["read"],
            queryFn: () => answers.shift()!(),
        })
        const unsubscribe = observer.subscribe(() => undefined)
        const read = () => observer.getCurrentResult()
        expect(firstReadFailed(read())).toBe(false)

        await expect.poll(() => read().isError).toBe(true)
        expect(firstReadFailed(read())).toBe(true)

        const retry = observer.refetch()
        expect(read()).toMatchObject({isError: false, isFetching: true})
        expect(firstReadFailed(read())).toBe(true)
        await retry
        expect(firstReadFailed(read())).toBe(false)

        // Later failures keep the data on screen.
        await observer.refetch()
        expect(firstReadFailed(read())).toBe(false)
        unsubscribe()
    })
})
