import {useMemo} from "react"

import Router from "next/router"

import {agentHandoffPath} from "../agents/agentHandoff"

import type {ChildSessionCards} from "./childSessionCards"
import {useChildSessions} from "./useChildSessions"

/** A chat's session cards whose click opens the session's own page. */
export const usePageChildSessionCards = ({
    projectId,
    workspaceId,
    chatId,
}: {
    projectId: string
    workspaceId: string
    chatId: string
}) => {
    const {byCallId, loadState, onMessagesChanged} = useChildSessions({projectId, chatId})
    const cards = useMemo<ChildSessionCards>(
        () => ({
            byCallId,
            loadState,
            onView: (test) => {
                if (!test.agent) return
                void Router.push(
                    agentHandoffPath({
                        base: `/w/${workspaceId}/p/${projectId}`,
                        appId: test.agent.id,
                        sessionId: test.session.session_id,
                    }),
                )
            },
        }),
        [byCallId, loadState, projectId, workspaceId],
    )
    return {cards, onMessagesChanged}
}
