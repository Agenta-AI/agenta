import {useMemo} from "react"

import {
    workflowArtifactQueryAtomFamily,
    workflowLatestRevisionQueryAtomFamily,
    workflowQueryAtomFamily,
} from "@agenta/entities/workflow"
import {atom, useAtomValue} from "jotai"

const numberOrUndefined = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === "") return undefined
    const version = Number(value)
    return Number.isFinite(version) ? version : undefined
}

export interface ChangeBase {
    revisionId?: string
    version?: number
}

export interface ChangeVersions {
    baseVersion?: number
    latestVersion?: number
    /** The display name, else the slug, of the agent the base revision belongs to. */
    agentName?: string
    workflowId?: string
    /** The agent's name is still being read. */
    naming: boolean
}

/**
 * The version each change saves on, and its agent's latest version, for "Saves as v{base + 1}"
 * and the conflict state before a click. The base comes from the server preview when it has one;
 * otherwise from the base revision. The latest version is the agent's latest-revision query, the
 * same one the latest-version check refreshes. Every field stays undefined until it loads.
 */
export const useChangeVersionsMany = (
    bases: readonly (ChangeBase | undefined)[],
): ChangeVersions[] => {
    const key = bases.map((base) => `${base?.revisionId ?? ""}:${base?.version ?? ""}`).join("|")
    const versions = useMemo(
        () =>
            atom((get) =>
                bases.map((base): ChangeVersions => {
                    const revisionQuery = get(workflowQueryAtomFamily(base?.revisionId ?? ""))
                    const revision = revisionQuery.data
                    const workflowId =
                        (revision as {workflow_id?: string | null} | null | undefined)
                            ?.workflow_id ?? undefined
                    const latest = get(workflowLatestRevisionQueryAtomFamily(workflowId ?? "")).data
                    const agentQuery = get(workflowArtifactQueryAtomFamily(workflowId ?? ""))
                    const agent = agentQuery.data
                    return {
                        baseVersion: base?.version ?? numberOrUndefined(revision?.version),
                        latestVersion: workflowId ? numberOrUndefined(latest?.version) : undefined,
                        agentName:
                            (workflowId && (agent?.name?.trim() || agent?.slug?.trim())) ||
                            undefined,
                        workflowId,
                        naming:
                            (Boolean(base?.revisionId) && revisionQuery.isPending) ||
                            (Boolean(workflowId) && agentQuery.isPending),
                    }
                }),
            ),
        // Keyed on the bases' values, not the array identity.
        [key],
    )
    return useAtomValue(versions)
}

/** `useChangeVersionsMany` for one change. */
export const useChangeVersions = (base: ChangeBase | undefined): ChangeVersions =>
    useChangeVersionsMany([base])[0]
