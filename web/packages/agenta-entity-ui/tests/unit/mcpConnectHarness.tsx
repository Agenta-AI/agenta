/** The connect step with the two buttons its view's footer draws, for the tests of its rules. */
import {
    useMcpConnectJourney,
    type McpConnectedEndpoint,
    type McpReconnectTarget,
} from "@agenta/entities/mcpEndpoint"

import {
    useMcpConnectScreens,
    type McpConnectScreensInput,
} from "../../src/mcpEndpoint/McpConnectJourney"

export interface ConnectHarnessProps {
    onClose: () => void
    reconnect?: McpReconnectTarget | null
    onConnected?: (endpoint: McpConnectedEndpoint) => void
    onCreateSecret?: McpConnectScreensInput["onCreateSecret"]
}

const Step = ({onClose, reconnect, onConnected, onCreateSecret}: ConnectHarnessProps) => {
    const journey = useMcpConnectJourney({
        reconnect,
        owner: "project",
        onConnected: (endpoint) => {
            onConnected?.(endpoint)
            onClose()
        },
    })
    const screens = useMcpConnectScreens({
        journey,
        reconnect,
        onClose,
        onCreateSecret: onCreateSecret ?? (() => undefined),
    })
    return (
        <>
            {screens.body}
            <button onClick={screens.cancelWait ?? onClose}>Cancel</button>
            <button
                disabled={!screens.canConfirm || screens.screen === "waiting"}
                onClick={() => void screens.confirm()}
            >
                {screens.confirmLabel}
            </button>
        </>
    )
}

export const ConnectHarness = ({open = true, ...props}: ConnectHarnessProps & {open?: boolean}) =>
    open ? <Step {...props} /> : null
