import type {McpConnectedEndpoint, McpReconnectTarget} from "@agenta/entities/mcpEndpoint"
import {FieldSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import type {ConnectionOwner} from "../../../../accounts/OwnerScopeField"

import {lazyView} from "./lazyView"

export interface McpConnectViewParams {
    /** Reconnect a server that exists already, instead of connecting a new one. */
    reconnect?: McpReconnectTarget | null
    /**
     * Who may own a new server's OAuth sign-in; the first is the default. Two ask "Who can use
     * it". Absent, the sign-in is the project's.
     */
    owners?: ConnectionOwner[]
    /** Nothing above the view names the server (a dialog of its own), so the title does. */
    standalone?: boolean
    /** The connection, once it is made, and whose sign-in it stored. The view has left by then. */
    onConnected?: (endpoint: McpConnectedEndpoint) => void
    /** The person left with no connection. */
    onLeft?: () => void
}

const McpConnectSkeleton = () => (
    <PaneBody>
        <FieldSkeleton />
    </PaneBody>
)

/**
 * "Connect" and the reconnect step. It stores the server in the project; adding it to an agent is a
 * separate write by the view that opened it. It leaves by itself when the connection is made.
 */
export const mcpConnectView = defineView<McpConnectViewParams>({
    id: "mcp.connect",
    apply: "on_save",
    section: "mcp",
    keepsParents: true,
    Component: lazyView(() => import("./McpConnectViewBody"), <McpConnectSkeleton />),
})
