// @vitest-environment jsdom
/**
 * The panel's Configuration on a phone (M07): three tabs (no Channels) and a tab switch that goes
 * back to the rows.
 */
import {act} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {AgentPanelContext, type AgentPanelApi} from "@/features/agent-layout/agentPanelContext"

vi.mock("@/features/chat/ConfigPane", () => ({ConfigPane: () => <div data-testid="agent-tab" />}))
vi.mock("@/features/agent-layout/AutomationsTab", () => ({
    AutomationsTab: () => <div data-testid="automations-tab" />,
}))
vi.mock("@/features/agent-layout/ChannelsTab", () => ({
    ChannelsTab: () => <div data-testid="channels-tab" />,
}))
vi.mock("@/features/agent-layout/AccessTab", () => ({AccessTab: () => null}))

const {ConfigurationRoot} = await import("@/features/agent-layout/ConfigurationRoot")

let host: HTMLDivElement
let root: Root
beforeEach(() => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const panel = (over: Partial<AgentPanelApi>): AgentPanelApi => ({
    content: "configuration",
    toggle: vi.fn(async () => true),
    close: vi.fn(async () => true),
    configTab: "agent",
    setConfigTab: vi.fn(),
    phone: true,
    available: {configuration: true, files: true, builder: true},
    ...over,
})

const mount = (api: AgentPanelApi, onCloseSection = vi.fn()) =>
    act(async () =>
        root.render(
            <Provider store={createStore()}>
                <AgentPanelContext.Provider value={api}>
                    <ConfigurationRoot
                        agentId="support"
                        revisionId="rev-4"
                        sessionId="s1"
                        workspaceId="w1"
                        projectId="p1"
                        phoneSection={null}
                        onCloseSection={onCloseSection}
                    />
                </AgentPanelContext.Provider>
            </Provider>,
        ),
    )

const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)

describe("panel Configuration on a phone", () => {
    it("shows three tabs", async () => {
        await mount(panel({}))
        expect(tabs()).toEqual(["Agent", "Automations", "Access"])
    })

    it("shows the Agent tab when the stored tab is Channels", async () => {
        await mount(panel({configTab: "channels"}))
        expect(host.querySelector('[data-testid="agent-tab"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="channels-tab"]')).toBeNull()
    })

    it("goes back to the rows on a tab switch", async () => {
        const api = panel({})
        const onCloseSection = vi.fn()
        await mount(api, onCloseSection)
        const access = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
            (tab) => tab.textContent === "Access",
        )!
        await act(async () =>
            access.dispatchEvent(new MouseEvent("mousedown", {bubbles: true, button: 0})),
        )
        expect(onCloseSection).toHaveBeenCalledOnce()
        expect(api.setConfigTab).toHaveBeenCalledWith("access")
    })

    it("shows the Automations tab", async () => {
        await mount(panel({configTab: "automations"}))
        expect(host.querySelector('[data-testid="automations-tab"]')).not.toBeNull()
    })

    it("keeps the Agent tab mounted under another tab, so its scroll stays", async () => {
        await mount(panel({}))
        const agent = host.querySelector('[data-testid="agent-tab"]')
        await mount(panel({configTab: "automations"}))
        expect(host.querySelector('[data-testid="agent-tab"]')).toBe(agent)
        expect(agent?.closest(".hidden")).not.toBeNull()
        await mount(panel({}))
        expect(agent?.closest(".hidden")).toBeNull()
    })

    it("on a wide window keeps four tabs", async () => {
        await mount(panel({phone: false}))
        expect(tabs()).toEqual(["Agent", "Automations", "Channels", "Access"])
        expect(host.querySelector('[data-testid="agent-tab"]')).not.toBeNull()
    })
})
