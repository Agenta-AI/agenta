// @vitest-environment jsdom
/**
 * Agent sharing in the channel UI: a private agent answers in channels like a shared one
 * (owner ruling 2026-10-26). The agent step lists every agent; the Publish hub of a private agent keeps its connect buttons; an off
 * binding can always be turned back on.
 */
import type {ComponentProps} from "react"

import {cleanup, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {buildAgentChannelsActions, type ChannelsClientLike} from "../../src/channels/actions"
import {ChannelAgentPicker} from "../../src/channels/ChannelAgentPicker"
import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {EMPTY_CONNECTIONS, NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelConnection} from "../../src/channels/types"

import {press, renderView} from "./channelPanelHarness"

afterEach(cleanup)

describe("ChannelAgentPicker", () => {
    const agents = [
        {id: "mine-private", name: "Recruiting helper"},
        {id: "shared", name: "Support triage"},
    ]

    it("lets the reader pick any agent it lists, a private one included", async () => {
        const onSelect = vi.fn()
        await renderView(
            <ChannelAgentPicker
                agents={agents}
                connections={EMPTY_CONNECTIONS}
                onSelect={onSelect}
                platform="slack"
            />,
        )
        await press(/^Recruiting helper/)
        expect(onSelect).toHaveBeenCalledWith("mine-private")
    })
})

describe("ChannelManagePanel of an off binding", () => {
    const offSlack: ChannelConnection = {
        platform: "slack",
        kind: "hosted",
        status: "connected",
        connectionId: "slack-1",
        workspaceName: "Acme workspace",
        agent: {id: "agent", name: "Support triage"},
        agentOff: true,
        dm: "allow",
        group: "allow",
        chats: [],
    }
    const listSpaces = async () => [
        {id: "dm", kind: "private" as const, name: "Direct messages"},
        {id: "c1", kind: "topic" as const, name: "support"},
        {id: "c2", kind: "topic" as const, name: "billing-help"},
    ]
    const panel = (props: Partial<ComponentProps<typeof ChannelManagePanel>>) => (
        <ChannelManagePanel
            agentName="Support triage"
            agentId="agent"
            connection={offSlack}
            onConnectHere={async () => {}}
            onDisconnect={async () => {}}
            actions={{...NOOP_ACTIONS, listSpaces}}
            {...props}
        />
    )

    it("lists where it is off and turns it on", async () => {
        const onTurnOn = vi.fn().mockResolvedValue(undefined)
        await renderView(panel({onTurnOn}))
        expect(document.body.textContent).toMatch(/#support or #billing-help/)
        await press("Turn on")
        expect(onTurnOn).toHaveBeenCalledTimes(1)
    })

    it("says so and offers Retry when Turn on is refused", async () => {
        const onTurnOn = vi.fn().mockRejectedValue(new Error("Not found."))
        await renderView(panel({onTurnOn}))
        await press("Turn on")
        expect(document.body.textContent).toContain("Could not turn Slack on.")
        expect(screen.getByRole("button", {name: "Retry"})).toBeDefined()
    })

    it("shows no off block for a binding that is on", async () => {
        await renderView(panel({connection: {...offSlack, agentOff: false}}))
        expect(screen.queryByRole("button", {name: "Turn on"})).toBeNull()
    })
})

describe("channel actions", () => {
    const refusal = {statusCode: 404, body: {detail: {code: "not_found", message: "Not found."}}}
    const binding = (flags: Record<string, unknown>) => ({
        id: "binding-1",
        flags,
        data: {references: {application: {id: "app-1"}}},
    })
    const fixture = () => {
        const client = {
            queryChannelConnections: vi.fn().mockResolvedValue({
                connections: [{id: "slack-1", channel: "slack", flags: {is_active: true}}],
            }),
            queryChannelAgents: vi
                .fn()
                .mockResolvedValue({agents: [binding({is_default: true, is_active: false})]}),
            queryChannelSpaces: vi.fn().mockResolvedValue({spaces: []}),
            editChannelAgent: vi.fn().mockResolvedValue({}),
            createChannelAgent: vi.fn().mockResolvedValue({}),
            createTelegramHostedBindLink: vi.fn().mockRejectedValue(refusal),
        }
        const actions = buildAgentChannelsActions({
            client: client as unknown as ChannelsClientLike,
            projectId: () => "project-1",
            appId: "app-1",
            resolveAgentName: () => "Support triage",
            hostedSlackInstallUrl: () => null,
        })
        return {client, actions}
    }

    it("marks a connection whose binding is off", async () => {
        const {actions} = fixture()
        const next = await actions.reload()
        expect(next.slack?.agentOff).toBe(true)
        expect(next.slack?.status).toBe("connected")
    })

    it("turns the binding on with its references and stored flags", async () => {
        const {client, actions} = fixture()
        await actions.turnOn("slack", "slack-1")
        expect(client.editChannelAgent).toHaveBeenCalledWith(
            {
                agent_id: "binding-1",
                agent: {
                    id: "binding-1",
                    data: {references: {application: {id: "app-1"}}},
                    flags: {is_default: true, is_active: true},
                },
            },
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
    })

    it("passes a refusal on with the server's message, naming no privacy rule", async () => {
        const {client, actions} = fixture()
        client.editChannelAgent.mockRejectedValue(refusal)
        await expect(actions.turnOn("slack", "slack-1")).rejects.toThrow("Not found.")
        await expect(actions.connectHostedTelegram()).rejects.toThrow("Not found.")
    })
})
