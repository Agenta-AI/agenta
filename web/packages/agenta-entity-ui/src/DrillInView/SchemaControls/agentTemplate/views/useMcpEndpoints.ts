import {useMemo} from "react"

import {
    mcpEndpointsQueryAtom,
    mcpReconnectTarget,
    type MCPEndpoint,
} from "@agenta/entities/mcpEndpoint"
import type {ViewNav} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {customMcpEndpoints} from "../mcpRail"

import {mcpConnectView} from "./mcpConnectView"

/** The project's `custom` servers, the namespace an agent's connection reference names. */
export const useCustomEndpoints = (): MCPEndpoint[] => {
    const query = useAtomValue(mcpEndpointsQueryAtom)
    return useMemo(() => customMcpEndpoints(query.data), [query.data])
}

/** Opens the reconnect step over this view. Undefined when the server has nothing to renew. */
export const useReconnect = (
    endpoint: MCPEndpoint | undefined,
    {push}: ViewNav,
): (() => void) | undefined =>
    useMemo(() => {
        const target = mcpReconnectTarget(endpoint)
        if (!target || !push) return undefined
        return () => void push(mcpConnectView, {reconnect: target}, {kind: "project"})
    }, [endpoint, push])
