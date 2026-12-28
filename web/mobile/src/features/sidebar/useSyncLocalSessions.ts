import {useEffect} from "react"

import {sessionStatusAtomFamily} from "@agenta/chat/state"
import {forgetLocalSessionsAtom, localSessionsAtom} from "@agenta/entities/session"
import {
    localSidebarSessionsAtom,
    type SessionListData,
    type SidebarSession,
} from "@agenta/navigation/sidebar"
import {pinnedSessionIdsAtom} from "@agenta/sessions/state"
import {projectIdAtom} from "@agenta/shared/state"
import {atom, useAtomValue, useSetAtom} from "jotai"

/** The sessions this browser sent into. The server lists one only once its first turn starts. */
const localSessionsHereAtom = atom((get): SidebarSession[] => {
    const projectId = get(projectIdAtom)
    const pinned = get(pinnedSessionIdsAtom)
    return Object.values(get(localSessionsAtom))
        .filter((session) => session.projectId === projectId)
        .map((session) => {
            const status = get(sessionStatusAtomFamily(session.sessionId))
            return {
                sessionId: session.sessionId,
                name: session.name,
                agentId: session.agentId,
                parentId: null,
                ownerUserId: null,
                activityAt: new Date(session.createdAt).toISOString(),
                pinned: pinned.includes(session.sessionId),
                underPin: false,
                archived: false,
                automation: false,
                running: status === "running",
                waiting: status === "awaiting",
                alive: false,
            }
        })
})

/** Hands the sessions of this browser to the list, and drops each one the server lists. */
export const useSyncLocalSessions = (list: SessionListData) => {
    const local = useAtomValue(localSessionsHereAtom)
    const publish = useSetAtom(localSidebarSessionsAtom)
    useEffect(() => publish(local), [local, publish])

    const forget = useSetAtom(forgetLocalSessionsAtom)
    const listedIds = list.kind === "ready" ? list.listedIds : null
    useEffect(() => {
        const known = local.map((session) => session.sessionId).filter((id) => listedIds?.has(id))
        if (known.length) forget(known)
    }, [forget, listedIds, local])
}
