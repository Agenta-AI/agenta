// @vitest-environment jsdom
import {useState} from "react"

import {cleanup, screen, within} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {EMPTY_CONNECTIONS, NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelConnection, ChannelConnections, ChannelsActions} from "../../src/channels/types"

import {click, PanelHarness, press, renderHost, renderPanel} from "./channelPanelHarness"

afterEach(cleanup)

const SLACK: ChannelConnection = {
    platform: "slack",
    kind: "hosted",
    status: "connected",
    connectionId: "slack-connection",
    agent: {id: "agent", name: "QA"},
    dm: "allow",
    group: "allow",
    chats: [],
}

/** A host like the agent pages: `reload` is the only thing that moves `connections`. */
const Host = ({
    actions,
    initial,
}: {
    actions: Omit<ChannelsActions, "reload"> & {reload: () => Promise<ChannelConnections>}
    initial: ChannelConnections
}) => {
    const [connections, setConnections] = useState(initial)
    const wired: ChannelsActions = {
        ...actions,
        reload: async () => {
            const next = await actions.reload()
            setConnections(next)
            return next
        },
    }
    return (
        <PanelHarness
            agentId="agent"
            agentName="QA"
            connections={connections}
            actions={wired}
            renderPanel={renderPanel}
        />
    )
}

const openPlatform = (platform: string) => click(screen.getByTestId(`channels-row-${platform}`))
const panel = () => screen.queryByTestId("panel")
const dialog = () => screen.queryByRole("alertdialog")

/** Presses Disconnect in the open manage view, then in its dialog. */
const disconnectOpen = async () => {
    // The manage panel loads on demand, so wait for its button to appear.
    await click(await screen.findByRole("button", {name: "Disconnect"}, {timeout: 5000}))
    await press("Disconnect", dialog()!)
}

it("closes the panel when the backend archived the row but answered with an error", async () => {
    const disconnect = vi.fn().mockRejectedValue(new Error("Internal Server Error"))
    const reload = vi.fn().mockResolvedValue(EMPTY_CONNECTIONS)
    await renderHost(
        <Host
            initial={{...EMPTY_CONNECTIONS, slack: SLACK}}
            actions={{...NOOP_ACTIONS, disconnect, reload}}
        />,
    )
    await openPlatform("slack")
    await disconnectOpen()
    expect(disconnect).toHaveBeenCalledWith("slack", "slack-connection")
    expect(reload).toHaveBeenCalled()
    expect(panel()).toBeNull()
})

it("shows a failed disconnect in the dialog when the row is still there", async () => {
    const disconnect = vi.fn().mockRejectedValue(new Error("Could not disconnect."))
    const reload = vi.fn().mockResolvedValue({...EMPTY_CONNECTIONS, slack: SLACK})
    await renderHost(
        <Host
            initial={{...EMPTY_CONNECTIONS, slack: SLACK}}
            actions={{...NOOP_ACTIONS, disconnect, reload}}
        />,
    )
    await openPlatform("slack")
    await disconnectOpen()
    expect(panel()).not.toBeNull()
    expect(within(dialog()!).getByRole("alert").textContent).toContain("Could not disconnect")
})

it("closes the panel after a clean disconnect", async () => {
    const disconnect = vi.fn().mockResolvedValue(undefined)
    const reload = vi.fn().mockResolvedValue(EMPTY_CONNECTIONS)
    await renderHost(
        <Host
            initial={{...EMPTY_CONNECTIONS, slack: SLACK}}
            actions={{...NOOP_ACTIONS, disconnect, reload}}
        />,
    )
    await openPlatform("slack")
    await disconnectOpen()
    expect(panel()).toBeNull()
})

const TELEGRAM_A: ChannelConnection = {
    platform: "telegram",
    kind: "custom",
    status: "connected",
    connectionId: "bot-a",
    handle: "@bot_a",
    agent: {id: "agent", name: "QA"},
    dm: "allow",
    group: "allow",
    chats: [],
}
const TELEGRAM_B: ChannelConnection = {...TELEGRAM_A, connectionId: "bot-b", handle: "@bot_b"}

const TWO_BOTS: ChannelConnections = {
    ...EMPTY_CONNECTIONS,
    telegram: TELEGRAM_A,
    agentConnections: {
        slack: [],
        telegram: [TELEGRAM_A, TELEGRAM_B],
        whatsapp: [],
        discord: [],
        teams: [],
    },
}

it("lists each of the agent's connections on a platform and disconnects only the selected one", async () => {
    const disconnect = vi.fn().mockResolvedValue(undefined)
    const reload = vi.fn().mockResolvedValue({
        ...EMPTY_CONNECTIONS,
        telegram: TELEGRAM_B,
        agentConnections: {slack: [], telegram: [TELEGRAM_B], whatsapp: [], discord: [], teams: []},
    })
    await renderHost(<Host initial={TWO_BOTS} actions={{...NOOP_ACTIONS, disconnect, reload}} />)
    await openPlatform("telegram")
    expect(screen.getByRole("button", {name: /@bot_b/})).toBeTruthy()

    await press(/@bot_a/)
    await disconnectOpen()
    expect(disconnect).toHaveBeenCalledWith("telegram", "bot-a")
    expect(disconnect).toHaveBeenCalledTimes(1)
    // The panel steps back to the list, which now holds only the bot that is left.
    expect(await screen.findByTestId("channels-connection-list")).toBeTruthy()
    expect(screen.queryByRole("button", {name: /@bot_a/})).toBeNull()
    expect(screen.getByRole("button", {name: /@bot_b/})).toBeTruthy()
})

it("opens the manage view of the connection picked in the list", async () => {
    const disconnect = vi.fn().mockResolvedValue(undefined)
    await renderHost(<Host initial={TWO_BOTS} actions={{...NOOP_ACTIONS, disconnect}} />)
    await openPlatform("telegram")
    await press(/@bot_b/)
    await disconnectOpen()
    expect(disconnect).toHaveBeenCalledWith("telegram", "bot-b")
})
