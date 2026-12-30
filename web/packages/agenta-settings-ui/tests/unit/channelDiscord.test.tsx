// @vitest-environment jsdom
import {cleanup, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    buildAgentChannelsActions,
    connectionsForAgent,
    groupKindsOf,
    mapSpaceRow,
    type ChannelsClientLike,
} from "../../src/channels/actions"
import {ChannelConnectFlow} from "../../src/channels/ChannelConnectFlow"
import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {CHANNEL_PLATFORMS, NOOP_ACTIONS, summarizeConnection} from "../../src/channels/helpers"
import type {ChannelConnection, ChannelSetupField} from "../../src/channels/types"

import {fill, press, renderView, setupField} from "./channelPanelHarness"

const FIELDS: ChannelSetupField[] = [
    {name: "bot_token", label: "Bot token", secret: true, required: true},
]

const INVITE_URL =
    "https://discord.com/oauth2/authorize?client_id=123&scope=bot&permissions=309237763136"

const CONNECTED: ChannelConnection = {
    connectionId: "dc-1",
    platform: "discord",
    kind: "custom",
    status: "connected",
    dm: "allow",
    group: "allow",
    chats: [],
    agent: {id: "agent", name: "QA"},
    handle: "@SupportAgent",
}

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe("Discord connect flow", () => {
    const renderFlow = async (overrides = {}) => {
        const onConnected = vi.fn()
        const connectCustom = vi.fn().mockResolvedValue(CONNECTED)
        const discordInviteUrl = vi.fn().mockResolvedValue(INVITE_URL)
        await renderView(
            <ChannelConnectFlow
                platform="discord"
                agentName="QA"
                onConnected={onConnected}
                actions={{
                    ...NOOP_ACTIONS,
                    loadSetup: async () => ({
                        manifest: null,
                        fields: FIELDS,
                        hostedAvailable: false,
                    }),
                    connectCustom,
                    discordInviteUrl,
                    ...overrides,
                }}
            />,
        )
        return {onConnected, connectCustom, discordInviteUrl}
    }
    const connect = async () => {
        await fill(setupField("bot_token"), "bot-token")
        await press("Connect bot")
    }
    const inviteLink = () => screen.queryByTestId("channels-discord-invite-link")

    it("connects, then shows the invite link before finishing", async () => {
        const {onConnected, connectCustom, discordInviteUrl} = await renderFlow()
        await connect()

        expect(connectCustom).toHaveBeenCalledWith("discord", {bot_token: "bot-token"})
        expect(discordInviteUrl).toHaveBeenCalledWith("dc-1")
        expect(inviteLink()?.getAttribute("href")).toBe(INVITE_URL)
        expect(onConnected).not.toHaveBeenCalled()

        await press("Done")
        expect(onConnected).toHaveBeenCalledTimes(1)
    })

    it("offers a retry when the invite link does not load, without connecting again", async () => {
        const discordInviteUrl = vi
            .fn()
            .mockRejectedValueOnce(new Error("Could not load the invite link."))
            .mockResolvedValueOnce(INVITE_URL)
        const {onConnected, connectCustom} = await renderFlow({discordInviteUrl})
        await connect()

        expect(inviteLink()).toBeNull()
        expect(onConnected).not.toHaveBeenCalled()

        await press("Retry")
        expect(connectCustom).toHaveBeenCalledTimes(1)
        expect(discordInviteUrl).toHaveBeenCalledTimes(2)
        expect(inviteLink()?.getAttribute("href")).toBe(INVITE_URL)
        expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
    })

    it("treats a setup document with no link as a failed load", async () => {
        const {onConnected} = await renderFlow({discordInviteUrl: vi.fn().mockResolvedValue(null)})
        await connect()

        expect(screen.getByRole("button", {name: "Retry"})).toBeTruthy()
        expect(onConnected).not.toHaveBeenCalled()
    })

    it("shows why Discord refused and keeps the token", async () => {
        const message =
            "Turn on the Message Content intent for this bot in the Discord Developer Portal, then try again."
        const {onConnected} = await renderFlow({
            connectCustom: vi.fn().mockRejectedValue(new Error(message)),
        })
        await connect()

        expect(screen.getByTestId("channels-connect-error").textContent).toContain(message)
        expect(setupField("bot_token").value).toBe("bot-token")
        expect(onConnected).not.toHaveBeenCalled()
    })
})

describe("Discord actions", () => {
    const fixture = () => {
        const client = {
            fetchChannelSetup: vi.fn().mockResolvedValue({
                setup: {fields: FIELDS, hosted_available: false},
            }),
            fetchChannelConnectionSetup: vi.fn().mockResolvedValue({
                setup: {document: {format: "url", content: INVITE_URL, link: INVITE_URL}},
            }),
            createChannelConnection: vi.fn().mockResolvedValue({
                connection: {
                    id: "dc-1",
                    channel: "discord",
                    flags: {is_active: true},
                    data: {
                        connection_locator: {application_id: "123"},
                        bot_user_id: "456",
                        bot_username: "SupportAgent",
                        application_name: "Support agent",
                    },
                },
            }),
            queryChannelAgents: vi.fn().mockResolvedValue({agents: []}),
            createChannelAgent: vi.fn().mockResolvedValue({}),
        }
        const actions = buildAgentChannelsActions({
            client: client as unknown as ChannelsClientLike,
            projectId: () => "project-1",
            appId: "app-1",
            resolveAgentName: () => null,
            hostedSlackInstallUrl: () => null,
        })
        return {client, actions}
    }

    it("sends the bot token as a credential on the discord channel", async () => {
        const {client, actions} = fixture()
        const created = await actions.connectCustom("discord", {bot_token: "bot-token"})
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {connection: {channel: "discord", data: {}, credentials: {bot_token: "bot-token"}}},
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
        expect(created?.platform).toBe("discord")
        expect(created?.handle).toBe("@SupportAgent")
    })

    it("reads the invite link from the connection's setup document", async () => {
        const {client, actions} = fixture()
        expect(await actions.discordInviteUrl("dc-1")).toBe(INVITE_URL)
        expect(client.fetchChannelConnectionSetup).toHaveBeenCalledWith(
            {connection_id: "dc-1"},
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
    })

    it("tells two Discord channels apart, by stored name or by channel id", () => {
        const row = (id: string, channelId: string, name?: string) =>
            mapSpaceRow({
                id,
                kind: "topic",
                ...(name ? {name} : {}),
                data: {external_locator: {guild_id: "900", channel_id: channelId, thread_id: ""}},
            })
        const named = [row("s1", "111", "support"), row("s2", "222", "sales")]
        expect(named.map((space) => space?.name)).toEqual(["support", "sales"])
        expect(named.map((space) => space?.externalId)).toEqual(["111", "222"])
        const unnamed = [row("s3", "111"), row("s4", "222")]
        expect(unnamed.map((space) => space?.name)).toEqual(["Channel 111", "Channel 222"])
    })

    it("answers in channels with the group switch, and lists Discord after WhatsApp", () => {
        expect(groupKindsOf("discord")).toEqual(["group", "topic"])
        expect(CHANNEL_PLATFORMS.indexOf("discord")).toBe(CHANNEL_PLATFORMS.indexOf("whatsapp") + 1)
        const out = connectionsForAgent([CONNECTED], "agent")
        expect(out.discord).toBe(CONNECTED)
        expect(out.agentConnections?.discord).toEqual([CONNECTED])
    })
})

describe("Discord row summary", () => {
    it("offers to connect when nothing is connected", () => {
        const row = summarizeConnection("discord", null, "agent")
        expect(row.action).toBe("connect")
        expect(row.sub).toBe("Chat with the agent in your Discord server")
    })

    it("asks for a new token when the token was revoked", () => {
        const row = summarizeConnection("discord", {...CONNECTED, status: "revoked"}, "agent")
        expect(row.sub).toBe("Bot token revoked · update it")
        expect(row.needsAttention).toBe(true)
    })

    it("offers to connect here when another agent answers", () => {
        const row = summarizeConnection(
            "discord",
            {...CONNECTED, agent: {id: "other", name: "Sales"}},
            "agent",
        )
        expect(row.action).toBe("connect-here")
        expect(row.sub).toBe("Connected to Sales")
    })

    it("counts channels, not groups", () => {
        const row = summarizeConnection(
            "discord",
            {...CONNECTED, chats: [{name: "support", type: "channel"}]},
            "agent",
        )
        expect(row.sub).toBe("@SupportAgent · 1 channel + DMs")
    })
})

describe("Discord manage panel", () => {
    const renderPanel = (connection: ChannelConnection, discordInviteUrl: () => Promise<string>) =>
        renderView(
            <ChannelManagePanel
                agentName="QA"
                agentId="agent"
                connection={connection}
                onConnectHere={async () => {}}
                onDisconnect={async () => {}}
                actions={{...NOOP_ACTIONS, discordInviteUrl}}
            />,
        )

    it("offers the invite link again", async () => {
        const openTab = vi.spyOn(window, "open").mockImplementation(() => null)
        await renderPanel(CONNECTED, async () => INVITE_URL)
        await press("Add to a server")
        expect(openTab.mock.calls[0]?.[0]).toBe(INVITE_URL)
    })

    it("shows an error and a retry when the invite link does not load", async () => {
        const discordInviteUrl = vi
            .fn()
            .mockRejectedValueOnce(new Error("Could not load the invite link."))
            .mockResolvedValueOnce(INVITE_URL)
        await renderPanel(CONNECTED, discordInviteUrl)
        expect(screen.queryByRole("button", {name: "Add to a server"})).toBeNull()

        await press("Retry")
        expect(discordInviteUrl).toHaveBeenCalledTimes(2)
        expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
        expect(screen.getByRole("button", {name: "Add to a server"})).toBeTruthy()
    })

    it("asks for a new token, and offers no invite link, once Discord revoked the bot", async () => {
        const discordInviteUrl = vi.fn(async () => INVITE_URL)
        await renderPanel({...CONNECTED, status: "revoked"}, discordInviteUrl)
        expect(discordInviteUrl).not.toHaveBeenCalled()
        await press("Update token")
        expect(screen.getByLabelText("Bot token")).toBeTruthy()
    })
})
