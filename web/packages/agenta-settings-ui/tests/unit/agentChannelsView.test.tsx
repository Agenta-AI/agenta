// @vitest-environment jsdom
/**
 * The Channels page of an agent: one list, the connected channels first, then API and Embed.
 * A row opens the production view in place under "Channels › <platform>", and "Channels" in the
 * breadcrumb returns to the list.
 */
import React, {act} from "react"

import {PaneRoot, PaneShell} from "@agenta/ui/pane"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const phone = vi.hoisted(() => ({value: false}))
vi.mock("@agenta/ui/phone", async (original) => ({
    ...(await original<object>()),
    useIsPhone: () => phone.value,
}))
vi.mock("../../src/channels/icons", () => ({AgentaMark: () => null, platformLogo: () => null}))
vi.mock("../../src/channels/lazyPanel", () => ({
    lazyPanel: () => () => (props: {connection?: {platform: string}; platform?: string}) => (
        <div data-testid="inner-view">{props.connection?.platform ?? props.platform}</div>
    ),
}))

import {AgentChannelsView} from "../../src/channels/AgentChannelsView"
import {EMPTY_CONNECTIONS, NOOP_ACTIONS} from "../../src/channels/helpers"
import {
    AGENT_ID,
    AGENT_NAME,
    slackHere,
    slackRevoked,
    telegramBotRemoved,
    telegramPending,
    telegramRevoked,
} from "../../src/channels/storyFixtures"
import type {ChannelConnections} from "../../src/channels/types"

// The pane watches its size; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}

let root: Root
let container: HTMLDivElement
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
})
afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    phone.value = false
})

const render = async (connections: ChannelConnections, extra = {}) => {
    await act(async () =>
        root.render(
            <PaneShell>
                <PaneRoot>
                    <AgentChannelsView
                        agentId={AGENT_ID}
                        agentName={AGENT_NAME}
                        connections={connections}
                        actions={NOOP_ACTIONS}
                        {...extra}
                    />
                </PaneRoot>
            </PaneShell>,
        ),
    )
}

const row = (channel: string) =>
    container.querySelector<HTMLElement>(`[data-focus-key="${channel}"]`)!
const press = (channel: string) => row(channel).querySelector<HTMLElement>("[data-row-press]")!
const order = () =>
    [...container.querySelectorAll("[data-focus-key]")].map((el) =>
        el.getAttribute("data-focus-key"),
    )

describe("AgentChannelsView", () => {
    it("lists every channel in one group, the connected one first", async () => {
        await render({...EMPTY_CONNECTIONS, slack: slackHere})
        expect(container.querySelectorAll("h2, h3")).toHaveLength(0)
        expect(order()[0]).toBe("slack")
        expect(row("slack").textContent).not.toContain("Not connected")
        expect(row("telegram").textContent).toContain("Not connected")
    })

    it("marks a broken channel", async () => {
        await render({...EMPTY_CONNECTIONS, slack: slackRevoked})
        expect(row("slack").textContent).toContain("Needs attention")
    })

    it("marks a channel whose bot was removed from a chat, and opens its manage view", async () => {
        await render({...EMPTY_CONNECTIONS, telegram: telegramBotRemoved})
        expect(row("telegram").textContent).toContain("Needs attention")
        await act(async () => press("telegram").click())
        expect(container.querySelector('[data-testid="inner-view"]')?.textContent).toBe("telegram")
    })

    it("marks the platform when a second connection of the agent is broken", async () => {
        await render({
            ...EMPTY_CONNECTIONS,
            slack: slackHere,
            agentConnections: {
                slack: [slackHere, {...slackRevoked, connectionId: "cx-2"}],
                telegram: [],
                whatsapp: [],
                discord: [],
                teams: [],
            },
        })
        expect(row("slack").textContent).toContain("Needs attention")
    })

    it("lists a platform with a working connection as connected even when a link is pending", async () => {
        await render({
            ...EMPTY_CONNECTIONS,
            telegram: telegramPending,
            agentConnections: {
                slack: [],
                telegram: [telegramPending, telegramRevoked],
                whatsapp: [],
                discord: [],
                teams: [],
            },
        })
        expect(order()[0]).toBe("telegram")
        expect(row("telegram").textContent).toContain("Needs attention")
        await act(async () => press("telegram").click())
        // The existing connection's manage view, not the hosted setup.
        expect(container.querySelector('[data-testid="inner-view"]')?.textContent).toBe("telegram")
        expect(container.querySelector("nav")?.textContent).toContain("Telegram")
        expect(container.querySelector("nav")?.textContent).not.toContain("Connect")
    })

    it("opens the manage view in place and returns with the breadcrumb", async () => {
        await render({...EMPTY_CONNECTIONS, slack: slackHere})
        press("slack").focus()
        await act(async () => press("slack").click())
        expect(container.querySelector('[data-testid="agent-channels-open-view"]')).not.toBeNull()
        expect(container.querySelector("nav")?.textContent).toContain("Channels")
        expect(container.querySelector("nav")?.textContent).toContain("Slack")
        expect(container.querySelector('[data-testid="inner-view"]')?.textContent).toBe("slack")
        const crumb = [...container.querySelectorAll("nav button")].find(
            (button) => button.textContent === "Channels",
        ) as HTMLButtonElement
        crumb.focus()
        await act(async () => crumb.click())
        expect(container.querySelector('[data-testid="agent-channels-open-view"]')).toBeNull()
        expect(document.activeElement).toBe(press("slack"))
        expect(order()[0]).toBe("slack")
    })

    it("on a phone covers the screen, keeps focus inside, and Escape goes back to the list", async () => {
        phone.value = true
        await render({...EMPTY_CONNECTIONS, slack: slackHere}, {page: true})
        await act(async () => press("slack").click())
        const layer = document.querySelector<HTMLElement>(
            '[data-testid="agent-channels-open-view-phone"]',
        )!
        expect(layer.getAttribute("role")).toBe("dialog")
        expect(layer.contains(document.activeElement)).toBe(true)
        expect(layer.querySelector('[data-testid="inner-view"]')?.textContent).toBe("slack")
        await act(async () => {
            layer.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))
        })
        expect(document.querySelector('[data-testid="agent-channels-open-view-phone"]')).toBeNull()
        expect(order()[0]).toBe("slack")
    })

    it("lists API and Embed after the channels, and opens each in place", async () => {
        const embed = vi.fn(({connectionId}: {connectionId: string | null}) => (
            <div data-testid="embed-view">{connectionId ?? "list"}</div>
        ))
        await render(EMPTY_CONNECTIONS, {api: <div data-testid="api-view" />, embed})
        expect(order().slice(-2)).toEqual(["api", "embed"])
        expect(row("api").textContent).toContain("Always on")

        await act(async () => press("api").click())
        let view = container.querySelector('[data-testid="agent-channels-open-view"]')!
        expect(container.querySelector("nav")?.textContent).toContain("API")
        expect(view.querySelector('[data-testid="api-view"]')).not.toBeNull()
        const crumb = [...container.querySelectorAll("nav button")].find(
            (button) => button.textContent === "Channels",
        ) as HTMLButtonElement
        await act(async () => crumb.click())

        await act(async () => press("embed").click())
        view = container.querySelector('[data-testid="agent-channels-open-view"]')!
        expect(container.querySelector("nav")?.textContent).toContain("Embed")
        expect(view.querySelector('[data-testid="embed-view"]')?.textContent).toBe("list")
    })

    it("lists neither API nor Embed when the host does not give them", async () => {
        await render(EMPTY_CONNECTIONS)
        expect(row("api")).toBeNull()
        expect(row("embed")).toBeNull()
    })

    it("says which embeds the agent has once they are known", async () => {
        const embed = () => null
        await render(EMPTY_CONNECTIONS, {embed})
        expect(row("embed").textContent).toBe("Embed")
        await render(EMPTY_CONNECTIONS, {embed, embedNames: []})
        expect(row("embed").textContent).toContain("Not set up")
        await render(EMPTY_CONNECTIONS, {embed, embedNames: ["Help center"]})
        expect(row("embed").textContent).toContain("Help center")
    })

    it("on a phone opens API over the screen", async () => {
        phone.value = true
        await render(EMPTY_CONNECTIONS, {page: true, api: <div data-testid="api-view" />})
        await act(async () => press("api").click())
        const layer = document.querySelector<HTMLElement>(
            '[data-testid="agent-channels-open-view-phone"]',
        )!
        expect(layer.querySelector('[data-testid="api-view"]')).not.toBeNull()
    })

    it("keeps API and Embed while the channels load or fail to load", async () => {
        const extra = {api: <div data-testid="api-view" />, embed: () => null}
        await render(EMPTY_CONNECTIONS, {...extra, loading: true})
        expect(row("api")).not.toBeNull()
        expect(row("embed")).not.toBeNull()
        expect(row("slack")).toBeNull()
        await render(EMPTY_CONNECTIONS, {...extra, loadError: "Could not load channels"})
        expect(container.textContent).toContain("Retry")
        await act(async () => press("api").click())
        expect(container.querySelector('[data-testid="api-view"]')).not.toBeNull()
    })

    it("shows skeleton rows while loading and Retry on a load error", async () => {
        await render(EMPTY_CONNECTIONS, {loading: true})
        expect(row("slack")).toBeNull()
        await render(EMPTY_CONNECTIONS, {loadError: "Could not load channels"})
        expect(container.textContent).toContain("Could not load channels")
        expect(container.textContent).toContain("Retry")
    })
})
