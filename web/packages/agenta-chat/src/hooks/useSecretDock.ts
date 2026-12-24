/**
 * Headless state for the secret docks: every parked `request_secret` call. The sibling of
 * `useConnectionDock` and `useElicitationDock`, so a host settles all three the same way.
 */
import {useCallback, useMemo, useRef} from "react"

import {createT} from "@agenta/i18n"
import chatMessagesCatalog from "@agenta/i18n/catalogs/chat.messages"
import type {UIMessage} from "ai"

import type {ClientToolOutputHandler} from "../clientTools/ClientToolPart"
import {getPendingSecretInteractions} from "../clientTools/secretInteractions"
import type {ClientToolMeta} from "../skin"

import {useHeldRequests} from "./useHeldRequests"
import {useSettlingIds} from "./useSettlingIds"

/** One empty list, so a dock that is off gives the same value at each update. */
const NONE: never[] = []

const tNow = createT(chatMessagesCatalog)

export interface UseSecretDockArgs {
    messages: UIMessage[]
    /** False suppresses the dock (still streaming, or the run was stopped). */
    enabled?: boolean
    onOutput?: ClientToolOutputHandler
}

export interface SecretDockState {
    /** A parked request still waits on the user (one not answered here). */
    open: boolean
    /**
     * Every parked request, one dock each. An answered one stays listed until its transcript row
     * arrives; the dock stack hides it meanwhile.
     */
    requests: ClientToolMeta[]
    /** Settle every parked request as the dock's Skip would. Rejects (and re-opens the dock)
     *  when a write fails. A no-op while nothing is parked. */
    dismiss: () => Promise<void>
    /** The docks' settle channel: `onOutput`, with the call marked settling while it is in flight. */
    settle: ClientToolOutputHandler
    /** Calls answered here whose transcript rows have not arrived (the host's in-flight check). */
    settlingIds: ReadonlySet<string>
}

export const useSecretDock = ({
    messages,
    enabled = true,
    onOutput,
}: UseSecretDockArgs): SecretDockState => {
    const found = useMemo(
        () => (enabled ? getPendingSecretInteractions(messages) : NONE),
        [messages, enabled],
    )
    const pending = useHeldRequests(messages, enabled, found)
    const {
        settlingIds,
        dismissedIds,
        settle,
        dismiss: dismissAll,
    } = useSettlingIds(pending, onOutput)
    const requests = useMemo(
        () => pending.filter((meta) => !dismissedIds.has(meta.toolCallId)),
        [pending, dismissedIds],
    )
    // `pending` through a ref: the host calls `dismiss` from a send handler with a stale closure.
    const pendingRef = useRef(pending)
    pendingRef.current = pending

    const dismiss = useCallback(async () => {
        await dismissAll(
            pendingRef.current,
            () => ({status: "cancelled"}),
            tNow("chat.messages.secretDismissFailed"),
        )
    }, [dismissAll])

    const open = pending.some((meta) => !settlingIds.has(meta.toolCallId))
    return {open, requests, dismiss, settle, settlingIds}
}
