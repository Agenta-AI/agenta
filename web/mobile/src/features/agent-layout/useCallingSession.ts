import type {SessionStream} from "@agenta/entities/session"
import {agentDisplayNameAtomFamily} from "@agenta/navigation"
import {useAtomValue} from "jotai"

import {useSessionHeader} from "../chat/useSessionHeader"

/** The session whose agent started this one. */
export type CallingSession =
    | {kind: "none"}
    | {kind: "loading"}
    /** Deleted, or not the reader's to see. */
    | {kind: "hidden"}
    | {kind: "session"; id: string; name: string | null; agent: string | null}

export const useCallingSession = (
    projectId: string,
    session: SessionStream | null | undefined,
): CallingSession => {
    const calling = session?.calling_session ?? null
    const parent = useSessionHeader(projectId, calling?.id ?? "")
    const agent = useAtomValue(agentDisplayNameAtomFamily(calling?.agent_id ?? ""))
    if (!calling) return {kind: "none"}
    if (parent.data === undefined && !parent.isError) return {kind: "loading"}
    if (!parent.data || parent.data.deleted_at) return {kind: "hidden"}
    return {
        kind: "session",
        id: calling.id,
        name: parent.data.name?.trim() || null,
        agent: agent || null,
    }
}
