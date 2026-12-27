import {useCallback} from "react"

import type {SidebarSession} from "@agenta/navigation/sidebar"
import {useQueryClient} from "@tanstack/react-query"

import {useLeaveSession} from "../chat/useLeaveSession"

const LIST_KEYS = ["sessions-page", "session-list", "sidebar-sessions", "sidebar-sessions-pinned"]

/** After a session leaves the list: move off its page, then read the lists again. */
export const useSessionRemoved = (projectURL: string) => {
    const queryClient = useQueryClient()
    const leaveSession = useLeaveSession(projectURL)
    const leave = useCallback(
        ({sessionId, agentId}: SidebarSession) => leaveSession({sessionId, appId: agentId}),
        [leaveSession],
    )
    const refresh = useCallback(() => {
        for (const key of LIST_KEYS) void queryClient.invalidateQueries({queryKey: [key]})
    }, [queryClient])
    return {leave, refresh}
}
