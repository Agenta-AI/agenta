import {DiscordConnect} from "./connect/DiscordConnect"
import {SlackConnect} from "./connect/SlackConnect"
import {TeamsConnect} from "./connect/TeamsConnect"
import {TelegramConnect} from "./connect/TelegramConnect"
import {WhatsAppConnect} from "./connect/WhatsAppConnect"
import {NOOP_ACTIONS} from "./helpers"
import type {ChannelInstallMode, ChannelPlatform, ChannelsActions} from "./types"

export interface ChannelConnectFlowProps {
    platform: ChannelPlatform
    /** Unset when the agent has no name yet; the Slack app is then created as "your agent". */
    agentName?: string
    /** Seeds the description of a new Slack app. */
    agentDescription?: string | null
    workspaceName?: string
    /** The hosted bot/app handle to show, e.g. "@newagentabot". */
    hostedHandle?: string
    actions?: ChannelsActions
    /** Which method the flow opens on. "custom" is how an agent gets a bot of its own. */
    initialMode?: ChannelInstallMode
    /** Connected connection ids before this attempt; the hosted Slack wait looks for a new one. */
    knownConnectionIds?: string[]
    /** This agent already answers through the Agenta bot, so that method is off. */
    hostedConnectedHere?: boolean
    /** The agent already has a connection on this platform; this one adds to it. */
    adding?: boolean
    /** Called once a connection is confirmed; the host reloads and shows manage. */
    onConnected: () => Promise<void> | void
    /** Leaves the flow, from the footer. Without it the footer has no Cancel. */
    onCancel?: () => void
    /** Polling cadence for the hosted waits, ms. Exposed for tests and stories. */
    pollIntervalMs?: number
}

/**
 * The connect flow of one platform. Slack and Telegram have an Agenta app or bot and the customer's
 * own; WhatsApp, Discord and Teams have only the customer's own.
 */
export const ChannelConnectFlow = ({
    platform,
    agentName,
    agentDescription,
    hostedHandle = "@agenta",
    actions = NOOP_ACTIONS,
    initialMode = "hosted",
    knownConnectionIds = [],
    hostedConnectedHere = false,
    adding = false,
    onConnected,
    onCancel,
    pollIntervalMs = 2500,
}: ChannelConnectFlowProps) => {
    const shared = {actions, onConnected, onCancel}
    const hosted = {...shared, initialMode, hostedHandle, pollIntervalMs}
    switch (platform) {
        case "slack":
            return (
                <SlackConnect
                    {...hosted}
                    agentName={agentName}
                    agentDescription={agentDescription}
                    knownConnectionIds={knownConnectionIds}
                    adding={adding}
                />
            )
        case "telegram":
            return <TelegramConnect {...hosted} hostedConnectedHere={hostedConnectedHere} />
        case "whatsapp":
            return <WhatsAppConnect {...shared} />
        case "discord":
            return <DiscordConnect {...shared} />
        case "teams":
            return <TeamsConnect {...shared} />
    }
}
