import {useMemo} from "react"

import type {Mount} from "@agenta/entities/session"
import {workflowMolecule} from "@agenta/entities/workflow"
import {atom, useAtomValue} from "jotai"

/** The name a drive shows: an agent's own drive goes by its agent, whose name stays current. */
export const driveDisplayName = (mount: Mount, agentName: string | null | undefined) =>
    (mount.agent_id && agentName) || mount.name || mount.slug || ""

/** Display names by mount id, for drives listed together. */
export const useDriveNames = (mounts: readonly Mount[]): Record<string, string> => {
    const agentIds = mounts.flatMap((mount) => (mount.agent_id ? [mount.agent_id] : []))
    const key = agentIds.join(",")
    const namesAtom = useMemo(
        () =>
            atom((get) =>
                Object.fromEntries(
                    key
                        .split(",")
                        .filter(Boolean)
                        .map((id) => [id, get(workflowMolecule.selectors.artifactName(id))]),
                ),
            ),
        [key],
    )
    const agentNames = useAtomValue(namesAtom) as Record<string, string | null> | undefined
    return useMemo(
        () =>
            Object.fromEntries(
                mounts.map((mount) => [
                    mount.id,
                    driveDisplayName(mount, mount.agent_id ? agentNames?.[mount.agent_id] : null),
                ]),
            ),
        [mounts, agentNames],
    )
}
