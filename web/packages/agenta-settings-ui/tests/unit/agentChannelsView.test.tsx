// @vitest-environment jsdom
/**
 * The Channels page of an agent: the connected channels and API first, then the others. A row opens
 * the production view in place under "Channels › <platform>", and "Channels" in the breadcrumb
 * returns to the list.
 */
import {act} from "react"

import {cleanup, screen, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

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

import {press, renderHost} from "./channelPanelHarness"

afterEach(cleanup)

const render = (connections: ChannelConnections, extra = {}) =>
    renderHost(
        <AgentChannelsView
            agentId={AGENT_ID}
            agentName={AGENT_NAME}
            connections={connections}
            actions={NOOP_ACTIONS}
            {...extra}
        />,
    )

const groupOf = (label: string) => screen.getByRole("region", {name: label})
const CONNECTED = "Connected"
const NOT_CONNECTED = "Not connected"
/** The row of a channel, wherever it is listed. */
const row = (title: string) => screen.queryByRole("button", {name: new RegExp(`^${title}`)})
const rowText = (title: string) => row(title)?.closest("[data-group-row]")?.textContent
const openedView = () => screen.queryByTestId("inner-view")?.textContent
const path = () => within(screen.getByRole("navigation"))

describe("AgentChannelsView", () => {
    it("lists the connected channel apart from the others", async () => {
        await render({...EMPTY_CONNECTIONS, slack: slackHere})
        expect(groupOf(CONNECTED).textContent).toContain("Slack")
        expect(groupOf(NOT_CONNECTED).textContent).not.toContain("Slack")
        expect(groupOf(NOT_CONNECTED).textContent).toContain("Telegram")
    })

    it("marks a broken channel", async () => {
        await render({...EMPTY_CONNECTIONS, slack: slackRevoked})
        expect(rowText("Slack")).toContain("Needs attention")
    })

    it("marks a channel whose bot was removed from a chat, and opens its manage view", async () => {
        await render({...EMPTY_CONNECTIONS, telegram: telegramBotRemoved})
        expect(rowText("Telegram")).toContain("Needs attention")
        await press(/^Telegram/)
        expect(openedView()).toBe("telegram")
    })

    it("marks the second connection of a platform when that one is broken", async () => {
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
        const rows = within(groupOf(CONNECTED)).getAllByRole("button", {name: /^Slack/})
        expect(rows).toHaveLength(2)
        expect(groupOf(CONNECTED).textContent).toContain("Needs attention")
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
        expect(groupOf(CONNECTED).textContent).toContain("Needs attention")
        expect(groupOf(NOT_CONNECTED).textContent).not.toContain("Telegram")
        await press(/^Telegram/)
        // The existing connection's manage view, not the hosted setup.
        expect(openedView()).toBe("telegram")
        expect(path().queryByText(/Connect/)).toBeNull()
    })

    it("opens the manage view in place and returns with the breadcrumb", async () => {
        await render({...EMPTY_CONNECTIONS, slack: slackHere})
        const slack = row("Slack")!
        slack.focus()
        await act(async () => slack.click())
        expect(path().getByText("Slack")).toBeTruthy()
        expect(openedView()).toBe("slack")

        const crumb = path().getByRole("button", {name: "Channels"})
        crumb.focus()
        await act(async () => crumb.click())
        expect(openedView()).toBeUndefined()
        expect(document.activeElement).toBe(row("Slack"))
    })

    it("opens API and Embed in place", async () => {
        const embed = vi.fn(({connectionId}: {connectionId: string | null}) => (
            <div data-testid="embed-view">{connectionId ?? "list"}</div>
        ))
        await render(EMPTY_CONNECTIONS, {api: <div data-testid="api-view" />, embed})
        await press(/^API/)
        expect(screen.getByTestId("api-view")).toBeTruthy()

        await act(async () => path().getByRole("button", {name: "Channels"}).click())
        expect(screen.queryByTestId("api-view")).toBeNull()
        await press(/^Embed/)
        expect(screen.getByTestId("embed-view").textContent).toBe("list")
    })

    it("lists neither API nor Embed when the host does not give them", async () => {
        await render(EMPTY_CONNECTIONS)
        expect(row("API")).toBeNull()
        expect(row("Embed")).toBeNull()
    })

    it("lists Embed as connected, with the names, once the agent has one", async () => {
        const embed = () => null
        await render(EMPTY_CONNECTIONS, {embed, embedNames: []})
        expect(groupOf(NOT_CONNECTED).textContent).toContain("Embed")
        cleanup()
        await render(EMPTY_CONNECTIONS, {embed, embedNames: ["Help center"]})
        expect(groupOf(CONNECTED).textContent).toContain("Embed")
        expect(rowText("Embed")).toContain("Help center")
    })

    it("keeps API and Embed while the channels load or fail to load", async () => {
        const extra = {api: <div data-testid="api-view" />, embed: () => null}
        await render(EMPTY_CONNECTIONS, {...extra, loading: true})
        expect(row("API")).not.toBeNull()
        expect(row("Embed")).not.toBeNull()
        expect(row("Slack")).toBeNull()
        cleanup()

        await render(EMPTY_CONNECTIONS, {...extra, loadError: "Could not load channels"})
        expect(screen.getByRole("button", {name: "Retry"})).toBeTruthy()
        await press(/^API/)
        expect(screen.getByTestId("api-view")).toBeTruthy()
    })
})
