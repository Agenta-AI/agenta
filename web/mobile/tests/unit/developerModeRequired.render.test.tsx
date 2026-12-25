// @vitest-environment jsdom
import {act} from "react"

import {activeUserIdAtom, navSimplifiedOverrideAtom} from "@agenta/shared/state"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DeveloperViewGate} from "@/features/developer/DeveloperViewGate"

vi.mock("@/features/developer/developerViews", async () => ({
    DEVELOPER_VIEWS: (await import("./developerViewFixtures")).TEST_DEVELOPER_VIEWS,
}))
vi.mock("next/router", () => ({useRouter: () => ({asPath: "/x", basePath: "/m"})}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined

const render = (developerMode: boolean) => {
    const store = createStore()
    store.set(activeUserIdAtom, "u1")
    store.set(navSimplifiedOverrideAtom, !developerMode)
    const host = document.createElement("div")
    root = createRoot(host)
    act(() => {
        root!.render(
            <Provider store={store}>
                <DeveloperViewGate viewId="lab-one" betaOnly>
                    <p>developer page</p>
                </DeveloperViewGate>
            </Provider>,
        )
    })
    return host
}

afterEach(() => {
    act(() => root?.unmount())
    localStorage.clear()
})

describe("a developer page while Developer Mode is off", () => {
    it("offers to turn Developer Mode on, and shows the page once it is on", () => {
        const host = render(false)
        expect(host.textContent).toContain("This page is part of Developer Mode")
        expect(host.textContent).not.toContain("developer page")

        const button = [...host.querySelectorAll("button")].find(
            (b) => b.textContent === "Turn on Developer Mode",
        )
        act(() => button!.click())
        expect(host.textContent).toContain("developer page")
    })

    it("shows the page straight away when Developer Mode is on", () => {
        expect(render(true).textContent).toContain("developer page")
    })
})
