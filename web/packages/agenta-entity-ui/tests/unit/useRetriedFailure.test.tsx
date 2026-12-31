/** The banner of a failed load stays, busy, from the press on Retry until that load ends. */
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useRetriedFailure} from "../../src/drive/useRetriedFailure"

let root: Root
let hook: ReturnType<typeof useRetriedFailure>
const load = vi.fn()

const Probe = ({fetching}: {fetching: boolean}) => {
    hook = useRetriedFailure(load, fetching)
    return null
}
const show = (fetching: boolean) => act(() => root.render(<Probe fetching={fetching} />))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
    vi.useFakeTimers()
    load.mockReset()
    root = createRoot(document.createElement("div"))
    show(false)
})
afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
})

describe("useRetriedFailure", () => {
    it("loads again and names the failure while the load runs, however long", () => {
        expect(hook.retried).toBeNull()
        act(() => hook.retry({kind: "folder", at: "reports"}))
        expect(load).toHaveBeenCalledOnce()
        show(true)
        pass(60_000)
        expect(hook.retried).toEqual({kind: "folder", at: "reports"})
    })

    it("lets go once the load has ended", () => {
        act(() => hook.retry({kind: "drive"}))
        show(true)
        show(false)
        expect(hook.retried).toEqual({kind: "drive"})
        pass(1_000)
        expect(hook.retried).toBeNull()
    })

    it("keeps the failure over a short gap between two loads", () => {
        act(() => hook.retry({kind: "drive"}))
        show(true)
        show(false)
        pass(100)
        show(true)
        pass(1_000)
        expect(hook.retried).toEqual({kind: "drive"})
    })
})
