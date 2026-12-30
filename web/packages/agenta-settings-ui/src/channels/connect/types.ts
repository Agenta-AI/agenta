import type {ChannelInstallMode, ChannelsActions} from "../types"

/** What the flow hands to the view of one platform. */
export interface PlatformConnectProps {
    actions: ChannelsActions
    onConnected: () => Promise<void> | void
    /** Leaves the flow; without it the footer has no Cancel. */
    onCancel?: () => void
}

/** The platforms that also have an Agenta app or bot. */
export interface HostedConnectProps extends PlatformConnectProps {
    initialMode: ChannelInstallMode
    hostedHandle: string
    pollIntervalMs: number
}
