// @vitest-environment jsdom
import {cleanup, screen, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {buildAgentChannelsActions, type ChannelsClientLike} from "../../src/channels/actions"
import {ChannelConnectFlow} from "../../src/channels/ChannelConnectFlow"
import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelConnection, ChannelSetupField} from "../../src/channels/types"

import {fill, press, renderView, setupField} from "./channelPanelHarness"

const FIELDS: ChannelSetupField[] = [
    {
        name: "phone_number_id",
        label: "Phone number ID",
        secret: false,
        required: true,
        pattern: "^\\d+$",
    },
    {name: "access_token", label: "Access token", secret: true, required: true},
    {name: "app_secret", label: "App secret", secret: true, required: true},
    {name: "reopen_template", label: "Re-open template (optional)", secret: false, required: false},
    {
        name: "reopen_template_language",
        label: "Template language (optional)",
        secret: false,
        required: false,
    },
]

const WEBHOOK_URL = "https://agenta.example/api/channels/whatsapp/events/"
const VERIFY_TOKEN = "verify-token-123"

const CONNECTED: ChannelConnection = {
    connectionId: "wa-1",
    platform: "whatsapp",
    kind: "custom",
    status: "connected",
    dm: "allow",
    group: "allow",
    chats: [],
    agent: {id: "agent", name: "QA"},
    handle: "+1 555 0100",
    webhookUrl: WEBHOOK_URL,
    webhookVerifyToken: VERIFY_TOKEN,
}

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

const valueOf = (testId: string) => screen.queryByTestId<HTMLInputElement>(testId)?.value

describe("WhatsApp connect flow", () => {
    const renderFlow = async (overrides = {}) => {
        const onConnected = vi.fn()
        const connectCustom = vi.fn().mockResolvedValue(CONNECTED)
        await renderView(
            <ChannelConnectFlow
                platform="whatsapp"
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
                    ...overrides,
                }}
            />,
        )
        return {onConnected, connectCustom}
    }
    const connect = async () => {
        await fill(setupField("phone_number_id"), "1234567890")
        await fill(setupField("access_token"), "EAAG-token")
        await fill(setupField("app_secret"), "app-secret")
        await press("Connect to WhatsApp")
    }

    it("connects, then shows the callback URL and verify token before finishing", async () => {
        const {onConnected, connectCustom} = await renderFlow()
        await connect()

        expect(connectCustom).toHaveBeenCalledWith("whatsapp", {
            phone_number_id: "1234567890",
            access_token: "EAAG-token",
            app_secret: "app-secret",
        })
        expect(valueOf("channels-whatsapp-webhook-url")).toBe(WEBHOOK_URL)
        expect(valueOf("channels-whatsapp-verify-token")).toBe(VERIFY_TOKEN)
        expect(onConnected).not.toHaveBeenCalled()

        await press("Done")
        expect(onConnected).toHaveBeenCalledTimes(1)
    })

    it("offers a retry when the setup does not load", async () => {
        const loadSetup = vi
            .fn()
            .mockRejectedValueOnce(new Error("network down"))
            .mockResolvedValue({manifest: null, fields: FIELDS, hostedAvailable: false})
        await renderFlow({loadSetup})
        expect(screen.queryByTestId("channels-field-phone_number_id")).toBeNull()

        await press("Retry")
        expect(loadSetup).toHaveBeenCalledTimes(2)
        expect(setupField("phone_number_id")).toBeTruthy()
    })

    it("finishes at once when the new connection lacks a webhook value", async () => {
        const {onConnected} = await renderFlow({
            connectCustom: vi.fn().mockResolvedValue({...CONNECTED, webhookVerifyToken: null}),
        })
        await connect()
        expect(valueOf("channels-whatsapp-verify-token")).toBeUndefined()
        expect(onConnected).toHaveBeenCalledTimes(1)
    })

    it("shows why Meta refused, in view, and keeps the form", async () => {
        const scrolled = vi.fn()
        Element.prototype.scrollIntoView = scrolled
        const refusal =
            "This token can't send messages from this number. In Meta Business Settings → " +
            "System users → <user>, assign the WhatsApp account with Full control."
        const {onConnected} = await renderFlow({
            connectCustom: vi.fn().mockRejectedValue(new Error(refusal)),
        })
        await connect()

        expect(screen.getByTestId("channels-connect-error").textContent).toContain(refusal)
        // The form is long: the error sits above it, so it is scrolled into view.
        expect(scrolled).toHaveBeenCalled()
        expect(setupField("access_token").value).toBe("EAAG-token")
        expect(onConnected).not.toHaveBeenCalled()
    })
})

describe("WhatsApp actions", () => {
    const fixture = () => {
        const client = {
            fetchChannelSetup: vi.fn().mockResolvedValue({
                setup: {
                    fields: FIELDS.map((field) => ({
                        ...field,
                        pattern: field.pattern ?? null,
                    })),
                    hosted_available: false,
                },
            }),
            createChannelConnection: vi.fn().mockResolvedValue({
                connection: {
                    id: "wa-1",
                    channel: "whatsapp",
                    flags: {is_active: true},
                    data: {
                        phone_number_id: "1234567890",
                        display_phone_number: "+1 555 0100",
                        verified_name: "Acme",
                        webhook_url: WEBHOOK_URL,
                        webhook_verify_token: VERIFY_TOKEN,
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

    it("sends the number id as data and the token and app secret as credentials", async () => {
        const {client, actions} = fixture()
        const created = await actions.connectCustom("whatsapp", {
            phone_number_id: "1234567890",
            access_token: "EAAG-token",
            app_secret: "app-secret",
            reopen_template: "reopen",
        })
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {
                connection: {
                    channel: "whatsapp",
                    data: {phone_number_id: "1234567890", reopen_template: "reopen"},
                    credentials: {access_token: "EAAG-token", app_secret: "app-secret"},
                },
            },
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
        expect(created?.platform).toBe("whatsapp")
        expect(created?.webhookUrl).toBe(WEBHOOK_URL)
        expect(created?.webhookVerifyToken).toBe(VERIFY_TOKEN)
        expect(created?.handle).toBe("+1 555 0100")
    })
})

describe("WhatsApp manage panel", () => {
    const renderPanel = (overrides = {}, connection: ChannelConnection = CONNECTED) =>
        renderView(
            <ChannelManagePanel
                agentName="QA"
                agentId="agent"
                connection={connection}
                onConnectHere={async () => {}}
                onDisconnect={async () => {}}
                actions={{...NOOP_ACTIONS, ...overrides}}
            />,
        )

    it("shows the callback URL and verify token, and no group switch or list of people", async () => {
        const readAudience = vi.fn().mockResolvedValue([])
        await renderPanel({readAudience})
        expect(valueOf("channels-whatsapp-webhook-url")).toBe(WEBHOOK_URL)
        expect(valueOf("channels-whatsapp-verify-token")).toBe(VERIFY_TOKEN)
        expect(screen.getByTestId("channels-behavior-dm")).toBeTruthy()
        expect(screen.queryByTestId("channels-behavior-group")).toBeNull()
        expect(readAudience).not.toHaveBeenCalled()
    })

    it("shows a masked verify token without a copy button", async () => {
        await renderPanel({}, {...CONNECTED, webhookVerifyToken: "****"})
        expect(valueOf("channels-whatsapp-verify-token")).toBe("****")
        const copies = within(screen.getByTestId("channels-whatsapp-webhook")).getAllByRole(
            "button",
            {name: /^Copy/},
        )
        expect(copies).toHaveLength(1)
        expect(copies[0].getAttribute("aria-label")).toContain("Callback URL")
    })

    it("replaces the access token alone, keeping the stored app secret", async () => {
        const updateCredentials = vi.fn().mockResolvedValue(undefined)
        await renderPanel({
            loadSetup: async () => ({manifest: null, fields: FIELDS, hostedAvailable: false}),
            updateCredentials,
        })
        await press("Update")
        await fill(screen.getByLabelText(/^Access token/), "EAAG-new-token")
        await press("Save")
        expect(updateCredentials).toHaveBeenCalledWith("wa-1", {access_token: "EAAG-new-token"})
    })

    it("asks for the access token and app secret when the backend declares no field", async () => {
        await renderPanel({
            loadSetup: async () => ({manifest: null, fields: [], hostedAvailable: false}),
        })
        await press("Update")
        expect(screen.getByLabelText(/^Access token/)).toBeTruthy()
        expect(screen.getByLabelText(/^App secret/)).toBeTruthy()
    })
})
