import {useMemo} from "react"

import type {Mount} from "@agenta/entities/session"
import {workflowArtifactQueryAtomFamily, workflowMolecule} from "@agenta/entities/workflow"
import {atom, useAtomValue} from "jotai"

/** The name a drive shows: an agent's own drive goes by its agent, whose name stays current. */
export const driveDisplayName = (mount: Mount, agentName: string | null | undefined) =>
    (mount.agent_id && agentName) || mount.name || mount.slug || ""

export interface DriveNames {
    /** Display names by mount id. */
    names: Record<string, string>
    /** True while an agent's name is still loading: show a skeleton, not the stored name. */
    loading: boolean
}

/** Display names by mount id, for drives listed together. */
export const useDriveNames = (mounts: readonly Mount[]): DriveNames => {
    const agentIds = mounts.flatMap((mount) => (mount.agent_id ? [mount.agent_id] : []))
    const key = agentIds.join(",")
    const agentsAtom = useMemo(
        () =>
            atom((get) => {
                const ids = key.split(",").filter(Boolean)
                return {
                    names: Object.fromEntries(
                        ids.map((id) => [id, get(workflowMolecule.selectors.artifactName(id))]),
                    ) as Record<string, string | null>,
                    loading: ids.some((id) => get(workflowArtifactQueryAtomFamily(id)).isPending),
                }
            }),
        [key],
    )
    const agents = useAtomValue(agentsAtom)
    return useMemo(
        () => ({
            names: Object.fromEntries(
                mounts.map((mount) => [
                    mount.id,
                    driveDisplayName(mount, mount.agent_id ? agents?.names[mount.agent_id] : null),
                ]),
            ),
            loading: Boolean(agents?.loading),
        }),
        [mounts, agents],
    )
}
