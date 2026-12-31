/** Which `request_connection` calls the paused turn holds, and which dock answers each one. */
import {parseGatewayTarget, type GatewayTarget} from "@agenta/entity-ui/clientTools"
import {buildRenderMap, isPendingClientToolInteraction} from "@agenta/playground/agent-chat"
import type {ToolUIPart, UIMessage} from "ai"

import type {ClientToolMeta} from "../skin"

import {clientToolMeta} from "./meta"

/** Whether this client-tool meta is the connect interaction (the registry's two dispatch axes). */
const isConnectInteraction = (meta: ClientToolMeta): boolean =>
    meta.renderKind === "connect" || meta.toolName === "request_connection"

/**
 * One parked connection and the dock that answers it: an app sign-in (`ConnectionDock`), or a
 * provider key for a gateway target (`ProviderKeyDock`). A call carrying both is a gateway target.
 */
export type ConnectRequest =
    | {kind: "app"; meta: ClientToolMeta}
    | {kind: "provider-key"; meta: ClientToolMeta; target: GatewayTarget}

export const connectRequestOf = (meta: ClientToolMeta): ConnectRequest => {
    const target = parseGatewayTarget(meta.input)
    return target ? {kind: "provider-key", meta, target} : {kind: "app", meta}
}

/**
 * The parked connect interactions the run is blocked on, in the order the agent asked for them.
 * Like `getPendingApprovals`, HITL only ever pauses the LAST assistant turn (see `isHitlPending`),
 * so only that turn is read.
 */
export const getPendingConnectInteractions = (messages: UIMessage[]): ClientToolMeta[] => {
    const last = messages[messages.length - 1]
    if (!last || last.role !== "assistant") return []
    const parts = last.parts ?? []
    const renderMap = buildRenderMap(parts as {type?: string; data?: unknown}[])
    const pending: ClientToolMeta[] = []
    for (const part of parts) {
        if (!isPendingClientToolInteraction(part as {type?: string; state?: string}, renderMap))
            continue
        const meta = clientToolMeta(part as ToolUIPart, renderMap)
        if (isConnectInteraction(meta)) pending.push(meta)
    }
    return pending
}
