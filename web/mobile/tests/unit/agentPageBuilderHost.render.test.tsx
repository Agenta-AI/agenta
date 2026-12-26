// @vitest-environment jsdom
//
// The agent pages' Builder: Ask Builder in the title row opens the agent's builder in the layout's
// right pane. It shares the stored panel state with the session screen.
import {act, type ComponentProps} from "react"

import {RightPaneHost} from "@agenta/ui/pane"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

vi.mock("next/router", () => {
    const router = {events: {on: () => undefined, off: () => undefined}}
    return {default: router, useRouter: () => router}
})
vi.mock("@/features/chat/SessionWorkspaceDrawers", () => ({SessionWorkspaceDrawers: () => null}))
// The chat is a button that opens a form with edits, in the pane's real view stack.
vi.mock("@/features/builder/BuilderPanel", async () => {
    const {BuilderPaneViews} = await import("@/features/builder/BuilderPaneViews")
    const {defineView, useViewForm, useViewOpener, useViewTitle} =
        await import("@agenta/ui/view-stack")
    const keyView = defineView<object>({
        id: "test.key",
        apply: "on_save",
        Component: () => {
            useViewTitle("Key")
            useViewForm({dirty: true, blocked: null, save: async () => true})
            return <div data-testid="key-form" />
        },
    })
    const OpenKey = () => {
        const {open} = useViewOpener()
        return (
            <button
                data-testid="open-key"
                onClick={() => void open(keyView, {}, {kind: "project"})}
            />
        )
    }
    return {
        BuilderPanel: ({
            subject,
            autoFocus,
            viewsRef,
        }: {
            subject: {kind: string; id?: string}
            autoFocus?: boolean
            viewsRef: ComponentProps<typeof BuilderPaneViews>["guardRef"]
        }) => (
            <BuilderPaneViews guardRef={viewsRef}>
                <div
                    data-testid="builder"
                    data-kind={subject.kind}
                    data-agent={subject.id}
                    data-autofocus={String(Boolean(autoFocus))}
                />
                <OpenKey />
            </BuilderPaneViews>
        ),
    }
})

vi.mock("@/features/nav/NavDrawer", () => ({NavDrawer: () => null}))

import {AgentPageBuilderHost} from "@/features/agent-layout/AgentPageBuilderHost"
import {agentPanelStateAtomFamily, panelStateKey} from "@/features/agent-layout/agentPanelState"
import {AgentBuilderButton} from "@/features/agent-pages/AgentBuilderButton"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const KEY = panelStateKey("anonymous", "proj-1")
let host: HTMLDivElement
let root: Root

beforeEach(() => {
    localStorage.clear()
    agentPanelStateAtomFamily.remove(KEY)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const render = async (store = createStore()) => {
    await act(async () =>
        root.render(
            <Provider store={store}>
                <RightPaneHost>
                    <AgentPageBuilderHost agentId="agent-1" workspaceId="ws-1" projectId="proj-1">
                        <div data-testid="page">
                            <AgentBuilderButton />
                        </div>
                    </AgentPageBuilderHost>
                </RightPaneHost>
            </Provider>,
        ),
    )
    return store
}
// The pane's content is portalled out of the host, so look in the whole document.
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
/** The Builder's code loads when the pane opens. */
const builderLoads = () =>
    vi.waitFor(
        async () => {
            await act(async () => undefined)
            expect(q("builder")).not.toBeNull()
        },
        {timeout: 5_000},
    )
const askButton = () => q("ask-builder-button") as HTMLButtonElement | null

describe("Ask Builder on an agent page", {timeout: 15_000}, () => {
    it("shows the page with the pane closed, and loads no builder", async () => {
        await render()
        expect(q("page")).not.toBeNull()
        expect(askButton()?.textContent).toBe("Ask")
        expect(askButton()?.getAttribute("aria-pressed")).toBe("false")
        expect(q("builder")).toBeNull()
    })

    it("opens the agent's builder from Ask Builder and stores it as the open panel", async () => {
        const store = await render()
        await act(async () => askButton()?.click())
        await builderLoads()
        expect(q("builder")?.getAttribute("data-kind")).toBe("agent")
        expect(q("builder")?.getAttribute("data-agent")).toBe("agent-1")
        expect(q("builder")?.getAttribute("data-autofocus")).toBe("true")
        expect(askButton()?.getAttribute("aria-pressed")).toBe("true")
        expect(store.get(agentPanelStateAtomFamily(KEY)).content).toBe("builder")
        await act(async () => askButton()?.click())
        expect(store.get(agentPanelStateAtomFamily(KEY)).content).toBeNull()
    })

    it("asks before the button closes the pane over a form with edits", async () => {
        const store = await render()
        const content = () => store.get(agentPanelStateAtomFamily(KEY)).content
        const answer = (text: string) =>
            [...document.querySelectorAll("button")].find((b) => b.textContent === text)
        await act(async () => askButton()?.click())
        await builderLoads()
        await act(async () => q("open-key")?.click())
        expect(q("key-form")).not.toBeNull()

        await act(async () => askButton()?.click())
        expect(document.body.textContent).toContain("You have unsaved changes")
        await act(async () => answer("Keep editing")?.click())
        expect(content()).toBe("builder")
        expect(q("key-form")).not.toBeNull()

        await act(async () => askButton()?.click())
        await act(async () => answer("Discard")?.click())
        expect(content()).toBeNull()
    })

    it("opens with the builder a session left open, without taking the focus", async () => {
        localStorage.setItem(KEY, JSON.stringify({content: "builder"}))
        await render()
        await builderLoads()
        expect(q("builder")?.getAttribute("data-autofocus")).toBe("false")
    })

    it("on a phone keeps the page on screen until the person opens the builder there", async () => {
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query.includes("max-width"),
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        }))
        localStorage.setItem(KEY, JSON.stringify({content: "builder"}))
        await render()
        expect(q("builder")).toBeNull()
        await act(async () => askButton()?.click())
        await builderLoads()
        vi.unstubAllGlobals()
    })

    it("shows nothing for a Files or Configuration panel left open in a session", async () => {
        localStorage.setItem(KEY, JSON.stringify({content: "configuration"}))
        await render()
        expect(q("builder")).toBeNull()
    })

    it("draws no Ask Builder outside an agent page", async () => {
        await act(async () => root.render(<AgentBuilderButton />))
        expect(host.querySelector("button")).toBeNull()
    })
})
