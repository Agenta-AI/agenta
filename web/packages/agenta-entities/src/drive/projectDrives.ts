/**
 * The project's drives for Settings > Drives: the list (`POST /mounts/query` with no filter, which
 * answers the drives that belong to no session, each with its `access` and `used_by`) and the
 * create, edit and archive writes. A write throws on failure, so a dialog can show the error.
 */
import {getMountsClient} from "@agenta/sdk/resources"
import {getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {atomWithQuery} from "jotai-tanstack-query"

import {mountSchema, projectScopedRequest, type Mount} from "@agenta/entities/session"

import {sessionMountsResponseSchema} from "../session/core/schema"
import {safeParseWithLogging} from "../shared/utils/zodSchema"
import type {Visibility} from "../sharing/core/schema"

/** The query key of the project's drive list. */
const projectMountsQueryKey = (projectId: string) => ["mounts", "project", projectId]

const queryProjectMounts = async ({
    projectId,
    abortSignal,
}: {
    projectId: string
    abortSignal?: AbortSignal
}): Promise<Mount[]> => {
    const data = await getMountsClient().queryMounts(
        {},
        projectScopedRequest(projectId, undefined, abortSignal, 1),
    )
    const validated = safeParseWithLogging(
        sessionMountsResponseSchema,
        data,
        "[queryProjectMounts]",
    )
    if (!validated) throw new Error("The drive list did not parse")
    return validated.mounts ?? []
}

/** The project's active drives that the member may open, oldest first. */
export const projectMountsQueryAtom = atomWithQuery<Mount[]>((get) => {
    const projectId = get(projectIdAtom) ?? ""
    return {
        queryKey: projectMountsQueryKey(projectId),
        queryFn: ({signal}) => queryProjectMounts({projectId, abortSignal: signal}),
        enabled: Boolean(projectId),
        staleTime: 30_000,
        refetchOnWindowFocus: false,
    }
})

/** Private or shared; null when the answer carries no policy (a read other than the list). */
export const driveVisibility = (mount: Mount): Visibility | null => mount.access?.visibility ?? null

/** The drive records change: the list, the lookups by slug and the agent drive lookups. */
const refreshMountRecords = (projectId: string) => {
    const queryClient = getHostQueryClient()
    return Promise.all(
        ["project", "slugs", "agent"].map((root) =>
            queryClient.invalidateQueries({queryKey: ["mounts", root, projectId]}),
        ),
    ).then(() => undefined)
}

const parseMount = (data: unknown, label: string): Mount => {
    const mount = safeParseWithLogging(mountSchema, (data as {mount?: unknown})?.mount, label)
    if (!mount) throw new Error("The drive did not parse")
    return mount
}

export interface MountFields {
    name: string
    description: string | null
}

/** A new shared drive. A taken slug answers 409 (`isConflictError`). */
export const createMount = async ({
    projectId,
    slug,
    name,
    description,
}: MountFields & {projectId: string; slug: string}): Promise<Mount> => {
    const data = await getMountsClient().createMount(
        {mount: {slug, name, description}},
        {...projectScopedRequest(projectId), ...SINGLE_ATTEMPT},
    )
    await refreshMountRecords(projectId)
    return parseMount(data, "[createMount]")
}

/** Overwrite a drive's name and description; the slug never changes. */
export const editMount = async ({
    projectId,
    mountId,
    name,
    description,
}: MountFields & {projectId: string; mountId: string}): Promise<Mount> => {
    const data = await getMountsClient().editMount(
        {mount_id: mountId, mount: {id: mountId, name, description}},
        {...projectScopedRequest(projectId), ...SINGLE_ATTEMPT},
    )
    await refreshMountRecords(projectId)
    return parseMount(data, "[editMount]")
}

/** Archive a drive: it leaves the list, and agents that list it can no longer open its files. */
export const archiveMount = async ({
    projectId,
    mountId,
}: {
    projectId: string
    mountId: string
}): Promise<void> => {
    await getMountsClient().archiveMount(
        {mount_id: mountId},
        {...projectScopedRequest(projectId), ...SINGLE_ATTEMPT},
    )
    await refreshMountRecords(projectId)
}
