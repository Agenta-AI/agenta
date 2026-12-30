// @vitest-environment jsdom
//
// The session page does not remount on a session switch, so a linked `?automation=` view on the
// next session must still open: the hook reads the link once per session, not once per mount.
import {act, createElement} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, describe, expect, it, vi} from "vitest"

const {open, readQueryParam, replaceQueryParam} = vi.hoisted(() => ({
    open: vi.fn(),
    readQueryParam: vi.fn(),
    replaceQueryParam: vi.fn(),
}))

vi.mock("@agenta/shared/utils", () => ({
    AUTOMATION_QUERY_PARAM: "automation",
    readQueryParam,
    replaceQueryParam,
}))
import {openAutomationAtom} from "@/features/automations/openAutomation"
import {useAutomationUrlSync} from "@/features/automations/useAutomationUrlSync"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: Root | undefined
let store = createStore()
const show = (id: string | null) => store.set(openAutomationAtom, id)

const Probe = ({scope, ready}: {scope: string; ready: boolean}) => {
    useAutomationUrlSync({enabled: true, scope, ready, open})
    return null
}

const renderScope = (scope: string, ready = true, before?: () => void) =>
    act(() => {
        before?.()
        root ??= createRoot(document.createElement("div"))
        root.render(createElement(Provider, {store}, createElement(Probe, {scope, ready})))
    })

afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    store = createStore()
    vi.clearAllMocks()
})

describe("useAutomationUrlSync", () => {
    it("reads the link again when the session changes without a remount", () => {
        readQueryParam.mockReturnValue("auto-a")
        renderScope("session-a")
        expect(open).toHaveBeenCalledWith("auto-a")

        readQueryParam.mockReturnValue("auto-b")
        renderScope("session-b")
        expect(open).toHaveBeenLastCalledWith("auto-b")
        expect(open).toHaveBeenCalledTimes(2)
    })

    it("reads only once for the same session", () => {
        readQueryParam.mockReturnValue("auto-a")
        renderScope("session-a")
        renderScope("session-a")
        expect(open).toHaveBeenCalledTimes(1)
    })

    it("leaves the next session's link alone while its agent resolves", () => {
        act(() => show("auto-a"))
        renderScope("session-a")
        expect(replaceQueryParam).toHaveBeenLastCalledWith("automation", "auto-a")
        replaceQueryParam.mockClear()

        // Session B's agent is still resolving when A's view closes.
        renderScope("session-b", false, () => show(null))
        expect(replaceQueryParam).not.toHaveBeenCalled()
    })

    it("does not write a view left open from the last session into the next one", () => {
        act(() => show("auto-a"))
        renderScope("session-a")
        replaceQueryParam.mockClear()
        renderScope("session-b", false)
        renderScope("session-b", true)
        expect(replaceQueryParam).not.toHaveBeenCalled()
    })
})
