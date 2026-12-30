/** The sign-in window opens blank inside the click, so a person can close it before the server answers. */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

const {handleRefresh, openToolAuthPopup} = vi.hoisted(() => ({
    handleRefresh: vi.fn(),
    openToolAuthPopup: vi.fn(),
}))
vi.mock("@agenta/entities/gatewayTool", () => ({
    fetchToolConnection: vi.fn(),
    useToolConnectionActions: () => ({handleRefresh, invalidateConnections: vi.fn()}),
}))
vi.mock("../../src/gatewayTool/utils/openToolAuthPopup", () => ({openToolAuthPopup}))
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const {useRefreshToolConnection} =
    await import("../../src/gatewayTool/hooks/useRefreshToolConnection")
type Refresh = ReturnType<typeof useRefreshToolConnection>

const connection = {id: "c1", data: {auth_scheme: "oauth"}} as unknown as Parameters<Refresh>[0]
const popup = {closed: false, close: vi.fn()}
let refresh: Refresh

beforeEach(() => {
    vi.useFakeTimers()
    popup.closed = false
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window)
    const Probe = () => {
        refresh = useRefreshToolConnection()
        return null
    }
    act(() => createRoot(document.createElement("div")).render(createElement(Probe)))
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    openToolAuthPopup.mockClear()
})

it("ends when the person closes the window, and does not open the sign-in later", async () => {
    const answer = Promise.withResolvers<unknown>()
    handleRefresh.mockReturnValue(answer.promise)
    const ended = vi.fn()
    void refresh(connection).then(ended)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ended).not.toHaveBeenCalled()
    popup.closed = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(ended).toHaveBeenCalledOnce()
    answer.resolve({connection: {data: {redirect_url: "https://provider.test"}}})
    await vi.advanceTimersByTimeAsync(1000)
    expect(openToolAuthPopup).not.toHaveBeenCalled()
})

it("shows the sign-in in the window that is still open", async () => {
    handleRefresh.mockResolvedValue({connection: {data: {redirect_url: "https://provider.test"}}})
    await refresh(connection)
    expect(openToolAuthPopup).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
})
