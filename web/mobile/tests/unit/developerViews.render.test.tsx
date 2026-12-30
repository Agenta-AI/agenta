// @vitest-environment jsdom
import {act, type ReactNode} from "react"

import {activeUserIdAtom, navSimplifiedOverrideAtom} from "@agenta/shared/state"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {DEVELOPER_VIEWS_ENV} from "@/features/developer/developerViewAccess"
import {DeveloperViewGate} from "@/features/developer/DeveloperViewGate"
import PlaygroundPage from "@/pages/w/[workspace_id]/p/[project_id]/apps/[app_id]/playground"

vi.mock("@/features/developer/developerViews", async () => ({
    DEVELOPER_VIEWS: (await import("./developerViewFixtures")).TEST_DEVELOPER_VIEWS,
}))

vi.mock("next/router", () => ({
    useRouter: () => ({
        asPath: "/w/ws/p/pr/lab-one",
        back: vi.fn(),
        query: {workspace_id: "ws", project_id: "pr", app_id: "app-1"},
    }),
}))

// Counts how many times the playground screen module loads. A hidden view must load none.
const playgroundScreenLoads = vi.hoisted(() => ({count: 0}))

vi.mock("@/features/playground/PlaygroundScreen", () => {
    playgroundScreenLoads.count += 1
    return {PlaygroundScreen: () => <p data-testid="playground-screen" />}
})

vi.mock("@/features/playground/states/PlaygroundSkeleton", () => ({
    PlaygroundSkeleton: () => <p data-testid="playground-skeleton" />,
}))

vi.mock("@/features/nav/AppShell", () => ({
    AppShell: ({children}: {children: ReactNode}) => <>{children}</>,
}))

vi.mock("@agenta/auth-ui", () => ({
    NotFoundScreen: ({path}: {path?: string}) => <p data-testid="not-found">{path}</p>,
}))
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

describe("developer views", () => {
    let root: Root
    let host: HTMLDivElement
    let store: ReturnType<typeof createStore>

    const render = (node: ReactNode) =>
        act(() => root.render(<Provider store={store}>{node}</Provider>))

    beforeEach(() => {
        host = document.createElement("div")
        document.body.append(host)
        root = createRoot(host)
        store = createStore()
        store.set(activeUserIdAtom, "u1")
        // Developer Mode off: it alone would turn every developer view on.
        store.set(navSimplifiedOverrideAtom, true)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
        vi.unstubAllEnvs()
    })

    describe("DeveloperViewGate", () => {
        const view = <p data-testid="view">view</p>

        it("renders nothing until the signed-in user is known", () => {
            store.set(activeUserIdAtom, null)
            vi.stubEnv(DEVELOPER_VIEWS_ENV, "lab-one")
            render(<DeveloperViewGate viewId="lab-one">{view}</DeveloperViewGate>)
            expect(host.innerHTML).toBe("")
        })

        it("renders the view when the deployment forces it on", () => {
            vi.stubEnv(DEVELOPER_VIEWS_ENV, "lab-one")
            render(<DeveloperViewGate viewId="lab-one">{view}</DeveloperViewGate>)
            expect(host.querySelector("[data-testid=view]")).not.toBeNull()
        })

        it("asks to turn on Developer Mode for a view that is off, and 404s an unknown id", () => {
            render(<DeveloperViewGate viewId="lab-one">{view}</DeveloperViewGate>)
            expect(host.querySelector("[data-testid=view]")).toBeNull()
            expect(host.querySelector("[data-testid=developer-mode-required]")).not.toBeNull()
            render(<DeveloperViewGate viewId="nope">{view}</DeveloperViewGate>)
            expect(host.querySelector("[data-testid=not-found]")).not.toBeNull()
        })

        it("with two view ids, renders the view when either one is on", () => {
            const ids = ["lab-one", "lab-two"] as const
            vi.stubEnv(DEVELOPER_VIEWS_ENV, "lab-two")
            render(<DeveloperViewGate viewId={ids}>{view}</DeveloperViewGate>)
            expect(host.querySelector("[data-testid=view]")).not.toBeNull()
            vi.stubEnv(DEVELOPER_VIEWS_ENV, "lab-gate")
            store = createStore()
            store.set(activeUserIdAtom, "u1")
            render(<DeveloperViewGate viewId={ids}>{view}</DeveloperViewGate>)
            expect(host.querySelector("[data-testid=view]")).toBeNull()
            expect(host.querySelector("[data-testid=developer-mode-required]")).not.toBeNull()
        })
    })

    describe("playground view", () => {
        it("A playground view that is off loads no screen code", () => {
            render(<PlaygroundPage />)
            expect(host.querySelector("[data-testid=not-found]")).not.toBeNull()
            expect(host.querySelector("[data-testid=playground-screen]")).toBeNull()
            expect(playgroundScreenLoads.count).toBe(0)
        })
    })
})
