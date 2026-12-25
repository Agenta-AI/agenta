// @vitest-environment jsdom
//
// The agent pages' Builder: Ask Builder in the title row opens the agent's builder in the layout's
// right pane. It shares the stored panel state with the session screen.
import {act} from "react"

import {RightPaneHost} from "@agenta/ui/pane"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

vi.mock("@/features/builder/BuilderPanel", () => ({
    BuilderPanel: ({
        subject,
        autoFocus,
    }: {
        subject: {kind: string; id?: string}
        autoFocus?: boolean
    }) => (
        <div
            data-testid="builder"
            data-kind={subject.kind}
            data-agent={subject.id}
            data-autofocus={String(Boolean(autoFocus))}
        />
    ),
}))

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
const askButton = () => q("ask-builder-button") as HTMLButtonElement | null

describe("Ask Builder on an agent page", () => {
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
        expect(q("builder")?.getAttribute("data-kind")).toBe("agent")
        expect(q("builder")?.getAttribute("data-agent")).toBe("agent-1")
        expect(q("builder")?.getAttribute("data-autofocus")).toBe("true")
        expect(askButton()?.getAttribute("aria-pressed")).toBe("true")
        expect(store.get(agentPanelStateAtomFamily(KEY)).content).toBe("builder")
        await act(async () => askButton()?.click())
        expect(store.get(agentPanelStateAtomFamily(KEY)).content).toBeNull()
    })

    it("opens with the builder a session left open, without taking the focus", async () => {
        localStorage.setItem(KEY, JSON.stringify({content: "builder"}))
        await render()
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
        expect(q("builder")).not.toBeNull()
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
