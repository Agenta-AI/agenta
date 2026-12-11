/**
 * Makes a parked "Connect X below" transcript row a link to X's dock. Wrap the transcript and the
 * docks; `focus` is the host's bring-forward (the `DockStack` handle) for a tool call id.
 */
import {useMemo, type ReactNode} from "react"

import {ConnectFocusContextProvider} from "@agenta/entity-ui/clientTools"

import type {ConnectionDockState} from "../hooks/useConnectionDock"

export interface ConnectionFocusProviderProps {
    connects: ConnectionDockState
    focus: (toolCallId: string) => void
    children: ReactNode
}

export const ConnectionFocusProvider = ({
    connects,
    focus,
    children,
}: ConnectionFocusProviderProps) => {
    const {requests, settlingIds} = connects
    // Keyed on the ids so the context value survives re-renders that change nothing.
    const idKey = requests
        .map((request) => request.meta.toolCallId)
        .filter((id) => !settlingIds.has(id))
        .join("|")
    const value = useMemo(
        () => ({focus, focusableIds: idKey ? idKey.split("|") : []}),
        [idKey, focus],
    )
    return <ConnectFocusContextProvider value={value}>{children}</ConnectFocusContextProvider>
}
