/** Who answers a request for a provider when the catalog gives its place to a form. */
import {act} from "react"

import {createRoot} from "react-dom/client"
import {expect, it, vi} from "vitest"

import {useProviderRequest} from "../../src/secretProvider/views/useProviderRequest"

it("a view that hands the request over does not answer it, unless it takes it back", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    const request = {onSaved: vi.fn(), onLeft: vi.fn()}
    let answer: ReturnType<typeof useProviderRequest> | null = null
    const View = () => {
        answer = useProviderRequest(request)
        return null
    }
    const leave = async (before: () => void) => {
        const root = createRoot(document.createElement("div"))
        await act(async () => root.render(<View />))
        before()
        await act(async () => root.unmount())
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
    await leave(() => answer?.handOver())
    expect(request.onLeft).not.toHaveBeenCalled()
    await leave(() => {
        answer?.handOver()
        answer?.takeBack()
    })
    expect(request.onLeft).toHaveBeenCalledOnce()
})
