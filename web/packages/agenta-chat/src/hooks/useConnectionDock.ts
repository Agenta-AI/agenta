/**
 * The parked `request_connection` calls of the paused turn, one dock each: an app sign-in or a
 * provider key. Each app request carries its place in the group the agent asked for together
 * ("1 of 3"), so the count stays put as the group's requests are answered.
 */
import {useCallback, useMemo, useRef} from "react"

import {gatewayDeclinedOutput} from "@agenta/entity-ui/clientTools"
import {createT} from "@agenta/i18n"
import chatConnectionDockCatalog from "@agenta/i18n/catalogs/chat.connectionDock"
import {declinedConnectOutput} from "@agenta/shared/clientTools"
import type {UIMessage} from "ai"

import type {ClientToolOutputHandler} from "../clientTools/ClientToolPart"
import {
    connectRequestOf,
    getPendingConnectInteractions,
    type ConnectRequest,
} from "../clientTools/connectInteractions"

import {useHeldRequests} from "./useHeldRequests"
import {useSettlingIds} from "./useSettlingIds"

/** One empty list, so a dock that is off gives the same value at each update. */
const NONE: never[] = []

export interface UseConnectionDockArgs {
    messages: UIMessage[]
    /** False when nothing is really parked (still streaming, or the run was stopped). */
    enabled?: boolean
    /** Settle channel for the docks and for `dismiss`. Without it both do nothing. */
    onOutput?: ClientToolOutputHandler
}

/** One parked connection, with its place among the apps of its group. */
export type ConnectDockRequest = ConnectRequest & {position: {index: number; total: number}}

export interface ConnectionDockState {
    /** Every parked connection in the agent's order, answered ones included until they leave. */
    requests: ConnectDockRequest[]
    open: boolean
    /** Declines every parked connection, as Skip would; rejects when one write fails. */
    dismiss: () => Promise<void>
    /** The docks' settle channel: `onOutput`, tracked in `settlingIds`. */
    settle: ClientToolOutputHandler
    /** Calls answered here whose transcript rows have not arrived. */
    settlingIds: ReadonlySet<string>
}

const tNow = createT(chatConnectionDockCatalog)

export const useConnectionDock = ({
    messages,
    enabled = true,
    onOutput,
}: UseConnectionDockArgs): ConnectionDockState => {
    const found = useMemo(
        () => (enabled ? getPendingConnectInteractions(messages) : NONE),
        [messages, enabled],
    )
    const pending = useHeldRequests(messages, enabled, found)

    // The group keeps each answered app until the docks empty; the next ask starts a new count.
    const groupRef = useRef<string[]>([])
    const requests = useMemo(() => {
        const all = pending.map(connectRequestOf)
        if (all.length === 0) groupRef.current = []
        const apps = all.filter((request) => request.kind === "app")
        const known = new Set(groupRef.current)
        const added = apps.map((r) => r.meta.toolCallId).filter((id) => !known.has(id))
        if (added.length) groupRef.current = [...groupRef.current, ...added]
        const group = groupRef.current
        return all.map((request) => ({
            ...request,
            position: {
                index: group.indexOf(request.meta.toolCallId) + 1,
                total: request.kind === "app" ? group.length : 1,
            },
        }))
    }, [pending])

    const {
        settlingIds,
        dismissedIds,
        settle,
        dismiss: dismissAll,
    } = useSettlingIds(pending, onOutput)
    const shown = useMemo(
        () => requests.filter((request) => !dismissedIds.has(request.meta.toolCallId)),
        [requests, dismissedIds],
    )

    // Read through a ref: the host calls `dismiss` from a send handler with a stale closure.
    const pendingRef = useRef(pending)
    pendingRef.current = pending

    const dismiss = useCallback(async () => {
        await dismissAll(
            pendingRef.current,
            (meta) => {
                const request = connectRequestOf(meta)
                return request.kind === "provider-key"
                    ? gatewayDeclinedOutput(request.target)
                    : (declinedConnectOutput(meta.input) as Record<string, unknown>)
            },
            tNow("chat.connectionDock.dismissFailed"),
        )
    }, [dismissAll])

    return {requests: shown, open: shown.length > 0, dismiss, settle, settlingIds}
}
