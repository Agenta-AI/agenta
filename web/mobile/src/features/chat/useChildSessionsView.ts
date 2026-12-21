import {useMemo} from "react"

import type {ChildSession, ChildSessionsView} from "@agenta/chat/transcript"
import {useActionableInteractions} from "@agenta/sessions/state"
import Router from "next/router"

import {agentHandoffPath} from "../agents/agentHandoff"

import {childSessionState, startSessionCalls} from "./childSessions"
import {useChildSessions, type StartedSession} from "./useChildSessions"

/** The sessions a chat started, as its transcript shows them. A click opens the session's own page. */
export const useChildSessionsView = ({
    projectId,
    workspaceId,
    chatId,
    agentId,
    onView,
}: {
    projectId: string
    workspaceId: string
    chatId: string
    /** The chat's own agent: a child on it needs no agent name, the reader is already on it. */
    agentId?: string | null
    /** Stable: the rows keep their identity across renders. */
    onView?: (child: StartedSession) => void
}) => {
    const sessions = useChildSessions({projectId, chatId})
    const {byCallId, loadState, readAt} = sessions
    // Only a paused child needs to know what it waits for.
    const paused = [...byCallId.values()].some((child) => child.status === "paused")
    const interactions = useActionableInteractions(paused ? projectId : "").data
    const view = useMemo<ChildSessionsView>(() => {
        const open =
            onView ??
            ((child: StartedSession) => {
                if (!child.agent) return
                void Router.push(
                    agentHandoffPath({
                        base: `/w/${workspaceId}/p/${projectId}`,
                        appId: child.agent.id,
                        sessionId: child.session.session_id,
                    }),
                )
            })
        const ids = new Set([...byCallId.values()].map((child) => child.session.session_id))
        return {
            hasRow: (sessionId) => ids.has(sessionId),
            startedBy: (parts) => {
                // One session has one row, also when a call shows up twice in the parts.
                const shown = new Set<string>()
                return startSessionCalls(parts).flatMap(({callId, pending}): ChildSession[] => {
                    const child = byCallId.get(callId)
                    if (!child) {
                        if (loadState === "error") return [{kind: "unavailable", key: callId}]
                        return pending || loadState === "loading"
                            ? [{kind: "loading", key: callId}]
                            : []
                    }
                    const id = child.session.session_id
                    if (shown.has(id)) return []
                    shown.add(id)
                    return [
                        {
                            kind: "session",
                            key: callId,
                            sessionId: id,
                            title: child.session.name?.trim() || null,
                            agent:
                                child.agent && child.agent.id !== agentId
                                    ? child.agent.name || null
                                    : null,
                            state: childSessionState({child, interactions, now: readAt}),
                            onOpen: child.agent ? () => open(child) : undefined,
                        },
                    ]
                })
            },
        }
    }, [byCallId, loadState, readAt, interactions, onView, projectId, workspaceId, agentId])
    return {...sessions, view}
}
