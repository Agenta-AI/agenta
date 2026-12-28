// @vitest-environment jsdom
import React, {act, useState} from "react"

import {cleanup, screen} from "@testing-library/react"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

vi.mock("../../src/channels/ChannelManagePanel", () => ({
    ChannelManagePanel: () => <div>Connected management</div>,
}))

import {ChannelConnectFlow} from "../../src/channels/ChannelConnectFlow"
import {NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelConnections, ChannelsActions} from "../../src/channels/types"

import {
    choose,
    click,
    fill,
    PanelHarness,
    press,
    renderHost,
    renderView,
} from "./channelPanelHarness"

beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {writeText: vi.fn().mockResolvedValue(undefined)},
    })
    vi.spyOn(window, "open").mockImplementation(() => null)
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
})
const advance = async (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

it("opening hosted Telegram creates no link until Get link is clicked", async () => {
    const mint = vi.fn().mockResolvedValue({
        url: "https://t.me/qa?start=synthetic",
        connectionId: "qa",
        expiresInSeconds: 30,
    })
    await renderView(
        <ChannelConnectFlow
            platform="telegram"
            agentName="QA"
            onConnected={vi.fn()}
            actions={{...NOOP_ACTIONS, connectHostedTelegram: mint}}
        />,
    )
    // Minting creates a pending connection on the server, so viewing the step must not do it.
    expect(mint).not.toHaveBeenCalled()
    await press("Get link")
    expect(mint).toHaveBeenCalledTimes(1)
})

it("mints one Telegram link when StrictMode replays the effect", async () => {
    const mint = vi.fn().mockResolvedValue({
        url: "https://t.me/qa?start=synthetic",
        connectionId: "qa",
        expiresInSeconds: 30,
    })
    await renderView(
        <React.StrictMode>
            <ChannelConnectFlow
                platform="telegram"
                agentName="QA"
                onConnected={vi.fn()}
                actions={{...NOOP_ACTIONS, connectHostedTelegram: mint}}
            />
        </React.StrictMode>,
    )
    await press("Get link")
    expect(mint).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("link", {name: "Open in Telegram"})).toBeTruthy()
})

it("keeps polling after copying the Telegram link", async () => {
    const count = vi.fn().mockResolvedValue(0)
    await renderView(
        <ChannelConnectFlow
            platform="telegram"
            agentName="QA"
            onConnected={vi.fn()}
            pollIntervalMs={100}
            actions={{
                ...NOOP_ACTIONS,
                connectHostedTelegram: async () => ({
                    url: "https://t.me/qa?start=synthetic",
                    connectionId: "qa",
                    expiresInSeconds: 30,
                }),
                countHostedTelegramBindings: count,
            }}
        />,
    )
    await press("Get link")
    expect(count).toHaveBeenCalledTimes(1)
    await press("Copy link")
    await advance(300)
    expect(count.mock.calls.length).toBeGreaterThan(1)
})

it("does not finish a Telegram connect after switching to custom mode", async () => {
    let resolvePoll!: (count: number) => void
    const count = vi
        .fn()
        .mockResolvedValueOnce(0)
        .mockImplementation(
            () =>
                new Promise<number>((resolve) => {
                    resolvePoll = resolve
                }),
        )
    const connected = vi.fn()
    await renderView(
        <ChannelConnectFlow
            platform="telegram"
            agentName="QA"
            onConnected={connected}
            pollIntervalMs={100}
            actions={{
                ...NOOP_ACTIONS,
                connectHostedTelegram: async () => ({
                    url: "https://t.me/qa?start=synthetic",
                    connectionId: "qa",
                    expiresInSeconds: 30,
                }),
                countHostedTelegramBindings: count,
            }}
        />,
    )
    await press("Get link")
    await advance(100)
    await choose(/^Your own/)
    await act(async () => resolvePoll(1))
    expect(connected).not.toHaveBeenCalled()
})

it("does not treat an existing revoked Slack row as a completed install", async () => {
    const connectHere = vi.fn()
    const connected = vi.fn()
    await renderView(
        <ChannelConnectFlow
            platform="slack"
            agentName="QA"
            onConnected={connected}
            pollIntervalMs={100}
            actions={{
                ...NOOP_ACTIONS,
                hostedSlackInstallUrl: async () => "https://slack.com/synthetic",
                reload: async () => ({
                    telegram: null,
                    slack: {
                        platform: "slack",
                        kind: "hosted",
                        status: "revoked",
                        connectionId: "revoked",
                        dm: "allow",
                        group: "allow",
                        chats: [],
                    },
                }),
                connectHere,
            }}
        />,
    )
    await press("Add to Slack")
    await advance(100)
    expect(connectHere).not.toHaveBeenCalled()
    expect(connected).not.toHaveBeenCalled()
})

it("does not retarget Slack after cancelling an in-flight poll", async () => {
    let resolveReload!: (value: unknown) => void
    const connectHere = vi.fn()
    const reload = vi
        .fn()
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveReload = resolve
                }),
        )
        .mockResolvedValue({telegram: null, slack: null})
    await renderView(
        <ChannelConnectFlow
            platform="slack"
            agentName="QA"
            onConnected={vi.fn()}
            pollIntervalMs={100}
            actions={{
                ...NOOP_ACTIONS,
                hostedSlackInstallUrl: async () => "https://slack.com/synthetic",
                reload,
                connectHere,
            }}
        />,
    )
    await press("Add to Slack")
    await advance(100)
    await press("Cancel")
    await act(async () =>
        resolveReload({
            telegram: null,
            slack: {
                platform: "slack",
                kind: "hosted",
                status: "connected",
                connectionId: "another-agent-connection",
                dm: "allow",
                group: "allow",
                chats: [],
            },
        }),
    )
    expect(connectHere).not.toHaveBeenCalled()
})

it("finishes Slack assignment when a poll publishes the installed connection", async () => {
    const connectHere = vi.fn().mockResolvedValue(undefined)
    const result: ChannelConnections = {
        telegram: null,
        slack: {
            platform: "slack",
            kind: "hosted",
            status: "connected",
            connectionId: "installed",
            dm: "allow",
            group: "allow",
            chats: [],
        },
    }
    const Host = () => {
        const [connections, setConnections] = useState<ChannelConnections>({
            slack: null,
            telegram: null,
        })
        const [actions] = useState<ChannelsActions>(() => ({
            ...NOOP_ACTIONS,
            hostedSlackInstallUrl: async () => "https://slack.com/synthetic",
            connectHere,
            reload: async () => {
                setConnections(result)
                return result
            },
        }))
        return (
            <PanelHarness
                agentId="agent"
                connections={connections}
                actions={actions}
                renderPanel={({children}) => <div>{children}</div>}
            />
        )
    }
    await renderHost(<Host />)
    await click(screen.getByTestId("channels-row-slack"))
    await press("Add to Slack")
    await advance(2500)
    expect(connectHere).toHaveBeenCalledWith("slack", "installed")
    expect(document.body.textContent).toContain("Connected management")
})

const valueOf = (testId: string) => screen.getByTestId<HTMLInputElement>(testId).value

const openSlackNaming = async (loadSetup: ChannelsActions["loadSetup"], description?: string) => {
    await renderView(
        <ChannelConnectFlow
            platform="slack"
            agentName="Product Copilot"
            agentDescription={description}
            onConnected={vi.fn()}
            actions={{...NOOP_ACTIONS, loadSetup}}
        />,
    )
    await choose(/^Your own/)
    // New app is the preselected choice.
    await press("Continue")
}

it("names a new Slack app from the agent and builds the manifest from it", async () => {
    const loadSetup = vi.fn(async () => ({
        manifest: '{"display_information":{"name":"Product Copilot"}}',
        fields: [],
        hostedAvailable: false,
    }))
    await openSlackNaming(loadSetup, "Answers product questions.")

    expect(valueOf("channels-slack-app-name")).toBe("Product Copilot")
    expect(valueOf("channels-slack-app-handle")).toBe("ProductCopilot")
    expect(valueOf("channels-slack-app-description")).toBe("Answers product questions.")

    await fill(screen.getByTestId("channels-slack-app-name"), "Support Desk")
    expect(valueOf("channels-slack-app-handle")).toBe("SupportDesk")

    await press("Next")
    expect(loadSetup).toHaveBeenLastCalledWith("slack", {
        name: "Support Desk",
        handle: "SupportDesk",
        description: "Answers product questions.",
    })
    expect(screen.getByTestId("channels-manifest").textContent).toContain("display_information")
})

it("stops deriving the handle once it is edited, and strips what Slack refuses", async () => {
    const loadSetup = vi.fn(async () => ({manifest: null, fields: [], hostedAvailable: false}))
    await openSlackNaming(loadSetup)

    expect(valueOf("channels-slack-app-description")).toBe("Talk to Product Copilot in Slack.")

    await fill(screen.getByTestId("channels-slack-app-handle"), "@copilot bot!")
    expect(valueOf("channels-slack-app-handle")).toBe("copilotbot")

    await fill(screen.getByTestId("channels-slack-app-name"), "Something Else")
    expect(valueOf("channels-slack-app-handle")).toBe("copilotbot")
})

it("finishes only on a Slack install that was not connected before", async () => {
    const connectHere = vi.fn().mockResolvedValue(undefined)
    const connected = vi.fn()
    const row = (connectionId: string) => ({
        platform: "slack" as const,
        kind: "hosted" as const,
        status: "connected" as const,
        connectionId,
        dm: "allow" as const,
        group: "allow" as const,
        chats: [],
    })
    const reload = vi
        .fn()
        .mockResolvedValueOnce({slack: row("old"), telegram: null, allConnections: [row("old")]})
        .mockResolvedValue({
            slack: row("old"),
            telegram: null,
            allConnections: [row("old"), row("new")],
        })
    await renderView(
        <ChannelConnectFlow
            platform="slack"
            agentName="QA"
            onConnected={connected}
            pollIntervalMs={100}
            knownConnectionIds={["old"]}
            adding
            actions={{
                ...NOOP_ACTIONS,
                hostedSlackInstallUrl: async () => "https://slack.com/synthetic",
                reload,
                connectHere,
            }}
        />,
    )
    await press("Add to Slack")
    await advance(100)
    expect(connectHere).not.toHaveBeenCalled()
    await advance(100)
    expect(connectHere).toHaveBeenCalledWith("slack", "new")
    expect(connected).toHaveBeenCalled()
})

it("turns the Agenta bot off when this agent already answers through it", async () => {
    const loadSetup = vi.fn(async () => ({
        manifest: null,
        fields: [{name: "bot_token", label: "Bot token", secret: true, required: true}],
        hostedAvailable: true,
    }))
    const mint = vi.fn()
    await renderView(
        <ChannelConnectFlow
            platform="telegram"
            agentName="QA"
            onConnected={vi.fn()}
            hostedConnectedHere
            actions={{...NOOP_ACTIONS, loadSetup, connectHostedTelegram: mint}}
        />,
    )
    await choose(/^Agenta bot/)
    expect(screen.queryByRole("button", {name: "Get link"})).toBeNull()
    expect(screen.getByRole("button", {name: "Connect bot"})).toBeTruthy()
    expect(mint).not.toHaveBeenCalled()
})
