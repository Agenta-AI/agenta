import {useMemo} from "react"

import Router from "next/router"

import {agentHandoffPath} from "../agents/agentHandoff"

import type {ChildSessionCards} from "./childSessionCards"
import {useChildSessions, type ChildSession} from "./useChildSessions"

/** A chat's session cards; a click opens the session's own page unless the host passes `onView`. */
export const usePageChildSessionCards = ({
    projectId,
    workspaceId,
    chatId,
    onView,
}: {
    projectId: string
    workspaceId: string
    chatId: string
    /** Stable: the cards keep their identity across renders. */
    onView?: (child: ChildSession) => void
}) => {
    const sessions = useChildSessions({projectId, chatId})
    const {byCallId, loadState} = sessions
    const cards = useMemo<ChildSessionCards>(
        () => ({
            byCallId,
            loadState,
            onView:
                onView ??
                ((child) => {
                    if (!child.agent) return
                    void Router.push(
                        agentHandoffPath({
                            base: `/w/${workspaceId}/p/${projectId}`,
                            appId: child.agent.id,
                            sessionId: child.session.session_id,
                        }),
                    )
                }),
        }),
        [byCallId, loadState, onView, projectId, workspaceId],
    )
    return {...sessions, cards}
}
