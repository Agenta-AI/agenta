import {useEffect, useState} from "react"

import {revalidateAgentRevisionReads, workflowMolecule} from "@agenta/entities/workflow"
import {
    agentAutoCommitScheduledAtomFamily,
    agentAutoCommitStatusAtomFamily,
    watchLatestVersion,
    type LatestVersion,
} from "@agenta/playground/state"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

/**
 * Follows the agent's latest version, which another person, tab or the agent itself can save. With
 * `autoUpdate` the host moves to it at once, unless a draft is not saved yet; otherwise the hook
 * returns the move for the host to offer.
 */
export const useAgentVersionFollow = ({
    revisionId,
    workflowId,
    onUpdate,
    autoUpdate = false,
    checkKey,
}: {
    revisionId: string | null
    workflowId: string | null
    /** Shows another version. Undefined: the host must stay on this one for now. */
    onUpdate?: (revisionId: string) => void
    autoUpdate?: boolean
    /** Checks again when it changes: pass the session id. */
    checkKey?: string | null
}): {update: (() => void) | undefined} => {
    // A commit made while this host was closed refetched no closed query: read again on mount.
    useEffect(() => {
        revalidateAgentRevisionReads(workflowId)
    }, [workflowId])

    const key = revisionId ?? ""
    const data = useAtomValue(workflowMolecule.selectors.data(key))
    const isDirty = useAtomValue(workflowMolecule.selectors.isDirty(key))
    const saveStatus = useAtomValue(agentAutoCommitStatusAtomFamily(key))
    const saveScheduled = useAtomValue(agentAutoCommitScheduledAtomFamily(key))
    const projectId = useAtomValue(projectIdAtom)

    const [latest, setLatest] = useState<LatestVersion | null>(null)
    const follows = Boolean(onUpdate)
    useEffect(() => {
        if (!follows || !workflowId || !projectId) return
        return watchLatestVersion({workflowId, projectId, onLatest: setLatest})
        // `checkKey` is a trigger: each change is one more check.
    }, [follows, workflowId, projectId, checkKey])

    const version = (data?.version as number | null | undefined) ?? null
    const newerId =
        latest?.workflowId === workflowId && version !== null && latest.version > Number(version)
            ? latest.id
            : null
    const settled = saveStatus === "idle" && !saveScheduled && !isDirty
    const autoUpdateId = autoUpdate && settled ? newerId : null
    useEffect(() => {
        if (autoUpdateId) onUpdate?.(autoUpdateId)
    }, [autoUpdateId, onUpdate])

    return {
        update: newerId && !autoUpdateId && onUpdate ? () => onUpdate(newerId) : undefined,
    }
}
