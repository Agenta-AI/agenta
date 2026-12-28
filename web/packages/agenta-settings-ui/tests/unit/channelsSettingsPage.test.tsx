// @vitest-environment jsdom
import {useState} from "react"

import {cleanup, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

vi.mock("../../src/channels/ChannelManagePanel", () => ({
    ChannelManagePanel: ({connection}: {connection: {connectionId?: string}}) => (
        <div data-testid={`manage-${connection.connectionId}`} />
    ),
}))

import {connectionsForAgent} from "../../src/channels/actions"
import {ChannelsSettingsPage} from "../../src/channels/ChannelsSettingsPage"
import {NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelConnection} from "../../src/channels/types"

import {click, press, renderHost, renderPanel} from "./channelPanelHarness"

afterEach(cleanup)

const AGENTS = [
    {id: "a1", name: "Support"},
    {id: "a2", name: "Growth"},
]

const connection = (over: Partial<ChannelConnection>): ChannelConnection => ({
    platform: "slack",
    kind: "hosted",
    status: "connected",
    dm: "allow",
    group: "allow",
    chats: [],
    ...over,
})

const SLACK_A2 = connection({connectionId: "s-a2", workspaceName: "Acme", agent: AGENTS[1]})
const ORPHAN = connection({connectionId: "s-orphan", workspaceName: "Beta", agent: null})
const PENDING = connection({
    connectionId: "t-pending",
    platform: "telegram",
    status: "pending",
    handle: "@pending_bot",
    agent: AGENTS[0],
})

describe("connectionsForAgent", () => {
    it("summarizes the agent's own connection and lists only its connections", () => {
        const mine = connection({connectionId: "s-a1", agent: AGENTS[0]})
        const result = connectionsForAgent([SLACK_A2, mine], "a1")
        expect(result.slack?.connectionId).toBe("s-a1")
        expect(result.agentConnections?.slack.map((c) => c.connectionId)).toEqual(["s-a1"])
        expect(result.allConnections).toHaveLength(2)
    })

    it("still summarizes another agent's connection when this one has none", () => {
        const result = connectionsForAgent([SLACK_A2], "a1")
        expect(result.slack?.connectionId).toBe("s-a2")
        expect(result.agentConnections?.slack).toEqual([])
    })
})

const Host = ({
    rows,
    onAgentChange,
}: {
    rows: ChannelConnection[]
    onAgentChange?: (id: string) => void
}) => {
    const [agentId, setAgentId] = useState("a1")
    return (
        <ChannelsSettingsPage
            agents={AGENTS}
            agentId={agentId}
            onAgentChange={(id) => {
                onAgentChange?.(id)
                setAgentId(id)
            }}
            connections={connectionsForAgent(rows, agentId)}
            onRetry={async () => undefined}
            actions={NOOP_ACTIONS}
            renderPanel={renderPanel}
        />
    )
}

const byTestId = (id: string) => screen.queryByTestId(id)
const clickTestId = (id: string) => click(byTestId(id))

describe("ChannelsSettingsPage", () => {
    it("opens a connection's manage view under the agent it answers as", async () => {
        const onAgentChange = vi.fn()
        await renderHost(<Host rows={[SLACK_A2]} onAgentChange={onAgentChange} />)
        await clickTestId("channels-card-s-a2")
        expect(onAgentChange).toHaveBeenCalledWith("a2")
        expect(await screen.findByTestId("manage-s-a2")).toBeTruthy()
    })

    it("asks for the agent before opening a connection that answers as none", async () => {
        const onAgentChange = vi.fn()
        await renderHost(<Host rows={[ORPHAN]} onAgentChange={onAgentChange} />)
        await clickTestId("channels-card-s-orphan")
        expect(onAgentChange).not.toHaveBeenCalled()
        expect(byTestId("channels-agent-picker")).not.toBeNull()
        expect(byTestId("manage-s-orphan")).toBeNull()
    })

    it("does not open a connection whose agent this member cannot see", async () => {
        const hidden = connection({
            connectionId: "s-private",
            workspaceName: "Gamma",
            agent: {id: "a-private", name: ""},
        })
        const onAgentChange = vi.fn()
        await renderHost(<Host rows={[hidden]} onAgentChange={onAgentChange} />)
        await clickTestId("channels-card-s-private")
        expect(onAgentChange).not.toHaveBeenCalled()
        expect(byTestId("panel")).toBeNull()
    })

    it("opens a pending link on its linking step, past the hub", async () => {
        await renderHost(<Host rows={[PENDING]} />)
        await clickTestId("channels-card-t-pending")
        expect(
            await screen.findByTestId("channels-get-telegram-link", {}, {timeout: 5000}),
        ).toBeTruthy()
        expect(byTestId("channels-list")).toBeNull()
        expect(byTestId("channels-connection-list")).toBeNull()
    })

    it("starts a new connection with the agent picker, then opens that platform", async () => {
        await renderHost(<Host rows={[SLACK_A2]} />)
        await clickTestId("channels-platform-slack")
        expect(byTestId("channels-agent-picker")).not.toBeNull()

        await press(/^Growth/, byTestId("channels-agent-picker")!)
        expect(byTestId("channels-connection-list")).not.toBeNull()
    })
})
