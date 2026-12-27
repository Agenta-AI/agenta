import {useState} from "react"

import {connectionScope, NOOP_ACTIONS} from "./helpers"
import {ConnectElsewhere} from "./manage/ConnectElsewhere"
import {ManageConnection} from "./manage/ManageConnection"
import {NotReady} from "./manage/NotReady"
import type {ChannelConnection, ChannelsActions} from "./types"

export interface ChannelManagePanelProps {
    connection: ChannelConnection
    /** The agent whose page is open; decides whether the "connect here" offer shows. */
    agentId?: string
    agentName: string
    workspaceName?: string
    /** The hosted bot/app handle to show, e.g. "@newagentabot". */
    hostedHandle?: string
    /** The real actions; defaults to no-op actions for previews. */
    actions?: ChannelsActions
    /** Retarget this connection to the current agent. */
    onConnectHere: () => Promise<void>
    onDisconnect: () => Promise<void>
    /** Start another connection on this platform. */
    onAdd?: () => void
    /** Open the connect flow on the custom method, so this agent gets a bot of its own. */
    onUseOwnBot?: () => void
    /** Open the connect flow again for this connection, to replace a dead install. */
    onReconnect?: () => void
    /** Turn the binding that answers here back on. */
    onTurnOn?: () => Promise<void>
    /** The footer's Cancel: one step back. */
    onCancel?: () => void
}

/** One connected channel. Its settings save at once; only a new token waits for Save. */
export const ChannelManagePanel = ({
    connection,
    agentId,
    agentName,
    hostedHandle = "@agenta",
    actions = NOOP_ACTIONS,
    onConnectHere,
    onDisconnect,
    onAdd,
    onUseOwnBot,
    onReconnect,
    onTurnOn,
    onCancel,
}: ChannelManagePanelProps) => {
    const {connectionId} = connection
    const scope = connectionScope(connection, agentId)
    // The settings hang off this agent's binding, which another agent's connection lacks.
    const elsewhere = scope === "elsewhere" || scope === "unassigned"
    const [openedElsewhere] = useState(elsewhere)
    if (!connectionId) return <NotReady />
    if (elsewhere)
        return (
            <ConnectElsewhere
                connection={connection}
                agentName={agentName}
                hostedHandle={hostedHandle}
                unassigned={scope === "unassigned"}
                onConnectHere={onConnectHere}
                onUseOwnBot={onUseOwnBot}
                onCancel={onCancel}
            />
        )
    const manage = (
        <ManageConnection
            connection={connection}
            connectionId={connectionId}
            agentName={agentName}
            hostedHandle={hostedHandle}
            actions={actions}
            onDisconnect={onDisconnect}
            onAdd={onAdd}
            onReconnect={onReconnect}
            onTurnOn={onTurnOn}
            onCancel={onCancel}
        />
    )
    // Moved here a moment ago: its settings fade in.
    return openedElsewhere ? <div className="ag-pane-swap">{manage}</div> : manage
}
