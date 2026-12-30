// @vitest-environment jsdom
import {cleanup, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    buildAgentChannelsActions,
    chatTypeOf,
    connectionsForAgent,
    groupKindsOf,
    mapSpaceRow,
    type ChannelsClientLike,
} from "../../src/channels/actions"
import {ChannelConnectFlow} from "../../src/channels/ChannelConnectFlow"
import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {
    CHANNEL_PLATFORMS,
    NOOP_ACTIONS,
    base64Bytes,
    connectionRowText,
    summarizeConnection,
} from "../../src/channels/helpers"
import type {
    ChannelConnection,
    ChannelSetupDocument,
    ChannelSetupField,
} from "../../src/channels/types"

import {fill, press, renderView, setupField} from "./channelPanelHarness"

const GUID = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
const GUID_ERROR = "Enter the ID as a GUID, for example 00000000-0000-0000-0000-000000000000."

const FIELDS: ChannelSetupField[] = [
    {
        name: "app_id",
        label: "Application (client) ID",
        secret: false,
        required: true,
        pattern: GUID,
        patternError: GUID_ERROR,
    },
    {
        name: "client_secret",
        label: "Client secret value",
        secret: true,
        required: true,
        help: "Copy the secret's Value, not its Secret ID.",
    },
    {
        name: "tenant_id",
        label: "Directory (tenant) ID",
        secret: false,
        required: true,
        pattern: GUID,
        patternError: GUID_ERROR,
    },
]

const APP_ID = "11111111-2222-3333-4444-555555555555"
const TENANT_ID = "66666666-7777-8888-9999-000000000000"
const ENDPOINT = "https://agenta.example.com/api/channels/teams/events/"
// "PK" and four more bytes, so the decode is checked byte for byte.
const ZIP_BYTES = [0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]
const PACKAGE: ChannelSetupDocument = {
    format: "zip",
    content: btoa(String.fromCharCode(...ZIP_BYTES)),
    filename: "agenta-teams-app.zip",
    link: null,
}

const CONNECTED: ChannelConnection = {
    connectionId: "teams-1",
    platform: "teams",
    kind: "custom",
    status: "connected",
    dm: "allow",
    group: "allow",
    chats: [],
    agent: {id: "agent", name: "QA"},
    webhookUrl: ENDPOINT,
}

let saved: {blob: Blob; filename: string}[]
beforeEach(() => {
    // jsdom has no object URLs and does not save files, so record what a click would save.
    saved = []
    const blobs = new Map<string, Blob>()
    URL.createObjectURL = vi.fn((blob: Blob) => {
        const url = `blob:test-${blobs.size}`
        blobs.set(url, blob)
        return url
    })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
    ) {
        const blob = blobs.get(this.href)
        if (blob) saved.push({blob, filename: this.download})
    })
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

const savedBytes = async () => {
    expect(saved).toHaveLength(1)
    // jsdom's Blob has no arrayBuffer(), so read it the old way.
    const buffer = await new Promise<ArrayBuffer>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as ArrayBuffer)
        reader.readAsArrayBuffer(saved[0].blob)
    })
    return Array.from(new Uint8Array(buffer))
}

const endpoint = () => screen.queryByTestId<HTMLInputElement>("channels-teams-endpoint")?.value

describe("Teams connect flow", () => {
    const renderFlow = async (overrides = {}) => {
        const onConnected = vi.fn()
        const connectCustom = vi.fn().mockResolvedValue(CONNECTED)
        const teamsAppPackage = vi.fn().mockResolvedValue(PACKAGE)
        await renderView(
            <ChannelConnectFlow
                platform="teams"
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
                    teamsAppPackage,
                    ...overrides,
                }}
            />,
        )
        return {onConnected, connectCustom, teamsAppPackage}
    }
    const fillAll = async () => {
        await fill(setupField("app_id"), APP_ID)
        await fill(setupField("client_secret"), "secret-value")
        await fill(setupField("tenant_id"), TENANT_ID)
    }

    it("refuses an id that is not a GUID before connecting", async () => {
        const {connectCustom} = await renderFlow()
        await fillAll()
        const connect = () => screen.getByRole<HTMLButtonElement>("button", {name: "Connect bot"})
        expect(connect().disabled).toBe(false)

        await fill(setupField("app_id"), "not-a-guid")
        expect(screen.getByTestId("channels-field-app_id").textContent).toContain(GUID_ERROR)
        expect(connect().disabled).toBe(true)
        expect(connectCustom).not.toHaveBeenCalled()
    })

    it("connects, then shows the endpoint and the app download before finishing", async () => {
        const {onConnected, connectCustom, teamsAppPackage} = await renderFlow()
        await fillAll()
        await press("Connect bot")

        expect(connectCustom).toHaveBeenCalledWith("teams", {
            app_id: APP_ID,
            client_secret: "secret-value",
            tenant_id: TENANT_ID,
        })
        expect(endpoint()).toBe(ENDPOINT)
        // The package is read on click only.
        expect(teamsAppPackage).not.toHaveBeenCalled()
        expect(onConnected).not.toHaveBeenCalled()

        await press("Download")
        expect(teamsAppPackage).toHaveBeenCalledWith("teams-1")
        expect(saved[0]?.filename).toBe("agenta-teams-app.zip")
        expect(saved[0]?.blob.type).toBe("application/zip")
        expect(await savedBytes()).toEqual(ZIP_BYTES)

        await press("Done")
        expect(onConnected).toHaveBeenCalledTimes(1)
    })

    it("copies the endpoint", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, "clipboard", {value: {writeText}, configurable: true})
        await renderFlow()
        await fillAll()
        await press("Connect bot")
        await press(/^Copy/)
        expect(writeText).toHaveBeenCalledWith(ENDPOINT)
    })

    it("shows an error when the package does not load, and saves nothing", async () => {
        await renderFlow({teamsAppPackage: vi.fn().mockResolvedValue(null)})
        await fillAll()
        await press("Connect bot")
        await press("Download")
        expect(screen.getByTestId("channels-teams-download-error")).toBeTruthy()
        expect(saved).toHaveLength(0)
    })

    it("shows why Microsoft refused and keeps the values", async () => {
        const message =
            "Microsoft rejected this client secret. Copy the secret's Value, not its Secret ID."
        const {onConnected} = await renderFlow({
            connectCustom: vi.fn().mockRejectedValue(new Error(message)),
        })
        await fillAll()
        await press("Connect bot")
        expect(screen.getByTestId("channels-connect-error").textContent).toContain(message)
        expect(setupField("app_id").value).toBe(APP_ID)
        expect(endpoint()).toBeUndefined()
        expect(onConnected).not.toHaveBeenCalled()
    })
})

describe("Teams actions", () => {
    it("tells two unnamed group chats apart by their conversation id", () => {
        const row = (id: string, conversationId: string) =>
            mapSpaceRow({
                id,
                kind: "group",
                data: {external_locator: {conversation_id: conversationId, thread_id: ""}},
            })
        const first = row("s1", "19:aaa@thread.v2")
        const second = row("s2", "19:bbb@thread.v2")
        expect(first?.unnamed).toBe(true)
        expect(first?.name).not.toBe(second?.name)
    })

    const fixture = (agentName: string | null = null) => {
        const client = {
            fetchChannelSetup: vi.fn().mockResolvedValue({
                setup: {fields: FIELDS, hosted_available: false},
            }),
            fetchChannelConnectionSetup: vi.fn().mockResolvedValue({setup: {document: PACKAGE}}),
            createChannelConnection: vi.fn().mockResolvedValue({
                connection: {
                    id: "teams-1",
                    channel: "teams",
                    flags: {is_active: true},
                    data: {
                        connection_locator: {app_id: APP_ID},
                        tenant_id: TENANT_ID,
                        webhook_url: ENDPOINT,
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
            resolveAgentName: (id) => (id === "app-1" ? agentName : null),
            hostedSlackInstallUrl: () => null,
        })
        return {client, actions}
    }

    it("sends the secret as a credential and the ids as data on the teams channel", async () => {
        const {client, actions} = fixture()
        const created = await actions.connectCustom("teams", {
            app_id: APP_ID,
            client_secret: "secret-value",
            tenant_id: TENANT_ID,
        })
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {
                connection: {
                    channel: "teams",
                    data: {app_id: APP_ID, tenant_id: TENANT_ID},
                    credentials: {client_secret: "secret-value"},
                },
            },
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
        expect(created?.platform).toBe("teams")
        expect(created?.webhookUrl).toBe(ENDPOINT)
    })

    it("names a new Teams connection after its agent, so the app package carries that name", async () => {
        const {client, actions} = fixture("Support bot")
        await actions.connectCustom("teams", {
            app_id: APP_ID,
            client_secret: "secret-value",
            tenant_id: TENANT_ID,
        })
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {
                connection: {
                    channel: "teams",
                    name: "Support bot",
                    data: {app_id: APP_ID, tenant_id: TENANT_ID},
                    credentials: {client_secret: "secret-value"},
                },
            },
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
    })

    it("sends no name for other platforms, which keep their discovered name", async () => {
        const {client, actions} = fixture("Support bot")
        await actions.connectCustom("slack", {client_secret: "secret-value"})
        const body = client.createChannelConnection.mock.calls[0]?.[0] as {
            connection: Record<string, unknown>
        }
        expect(body.connection.channel).toBe("slack")
        expect(body.connection).not.toHaveProperty("name")
    })

    it("reads the package from the connection's setup document, keeping format and filename", async () => {
        const {client, actions} = fixture()
        expect(await actions.teamsAppPackage("teams-1")).toEqual(PACKAGE)
        expect(client.fetchChannelConnectionSetup).toHaveBeenCalledWith(
            {connection_id: "teams-1"},
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
    })

    it("answers in channels and group chats with the group switch, and lists Teams last", () => {
        expect(groupKindsOf("teams")).toEqual(["group", "topic"])
        // A team channel is a channel; a group chat stays a group.
        expect(chatTypeOf("topic", "teams")).toBe("channel")
        expect(chatTypeOf("group", "teams")).toBe("group")
        // One team channel and one group chat count as two chats, not two channels.
        const chats = [
            {name: "General", type: chatTypeOf("topic", "teams")},
            {name: "Launch", type: chatTypeOf("group", "teams")},
        ]
        expect(connectionRowText({...CONNECTED, dm: "off", chats}).detail).toContain("2 chats")
        expect(CHANNEL_PLATFORMS.at(-1)).toBe("teams")
        const out = connectionsForAgent([CONNECTED], "agent")
        expect(out.teams).toBe(CONNECTED)
        expect(out.agentConnections?.teams).toEqual([CONNECTED])
    })

    it("decodes base64 byte for byte, ignoring line breaks", () => {
        const wrapped = `${PACKAGE.content!.slice(0, 4)}\n${PACKAGE.content!.slice(4)}`
        expect(Array.from(base64Bytes(wrapped))).toEqual(ZIP_BYTES)
    })
})

describe("Teams row summary", () => {
    it("offers to connect when nothing is connected", () => {
        const row = summarizeConnection("teams", null, "agent")
        expect(row.action).toBe("connect")
        expect(row.sub).toBe("Chat with the agent in Microsoft Teams")
    })

    it("asks for a new secret when Microsoft rejected it", () => {
        const row = summarizeConnection("teams", {...CONNECTED, status: "revoked"}, "agent")
        expect(row.sub).toBe("Client secret rejected · update it")
        expect(row.needsAttention).toBe(true)
    })
})

describe("Teams manage panel", () => {
    const renderPanel = (connection: ChannelConnection) =>
        renderView(
            <ChannelManagePanel
                agentName="QA"
                agentId="agent"
                connection={connection}
                onConnectHere={async () => {}}
                onDisconnect={async () => {}}
                actions={{...NOOP_ACTIONS, teamsAppPackage: async () => PACKAGE}}
            />,
        )

    it("shows the endpoint again and offers the download", async () => {
        await renderPanel(CONNECTED)
        expect(endpoint()).toBe(ENDPOINT)
        await press("Download")
        expect(await savedBytes()).toEqual(ZIP_BYTES)
    })

    it("asks for a new client secret when Microsoft rejected it", async () => {
        await renderPanel({...CONNECTED, status: "revoked"})
        await press("Update token")
        expect(screen.getByLabelText(/^Client secret/)).toBeTruthy()
    })
})
