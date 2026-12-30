/** The writes of a drive. There is no move endpoint, so a rename is read, upload, delete. */
import {getMountsClient} from "@agenta/sdk/resources"
import {SINGLE_ATTEMPT} from "@agenta/shared/utils"
import {type QueryClient} from "@tanstack/react-query"

import {type Mount, projectScopedRequest} from "@agenta/entities/session"

import {fetchMountFileBlob, uploadMountFile} from "./driveMedia"
import {nameOf, parentOf} from "./driveTreeView"

/** Refetches the project's listings, and the file texts unless `contents` is off. */
export const refreshMountListing = (
    queryClient: QueryClient,
    projectId: string,
    {contents = true}: {contents?: boolean} = {},
): Promise<void> => {
    const roots = ["files", "files-latest", "files-root", "files-dir"]
    if (contents) roots.push("file")
    return Promise.all(
        roots.map((root) => queryClient.invalidateQueries({queryKey: ["mounts", root, projectId]})),
    ).then(() => undefined)
}

interface DriveWriteTarget {
    mount: Mount
    /** Mount-relative path. */
    path: string
    projectId: string
}

export async function createMountFolder({mount, path, projectId}: DriveWriteTarget) {
    await getMountsClient().createMountFolder(
        {mount_id: mount.id, path},
        {...projectScopedRequest(projectId), ...SINGLE_ATTEMPT},
    )
}

export async function deleteMountPath({mount, path, projectId}: DriveWriteTarget) {
    await getMountsClient().deleteMountFile(
        {mount_id: mount.id, path},
        {...projectScopedRequest(projectId), ...SINGLE_ATTEMPT},
    )
}

/** Write text to a path (a new file or an overwrite). */
export async function saveMountText({
    mount,
    path,
    projectId,
    text,
}: DriveWriteTarget & {text: string}) {
    const name = nameOf(path)
    await uploadMountFile({
        mountId: mount.id,
        destFolder: parentOf(path),
        destName: name,
        file: new File([text], name, {type: "text/plain"}),
        projectId,
    })
}

/** Move one FILE's bytes to a new mount-relative path. */
export async function moveMountFile({
    mount,
    path,
    projectId,
    toPath,
}: DriveWriteTarget & {toPath: string}) {
    const blob = await fetchMountFileBlob({mountId: mount.id, projectId, path})
    if (!blob) throw new Error("The file did not load")
    const name = nameOf(toPath)
    await uploadMountFile({
        mountId: mount.id,
        destFolder: parentOf(toPath),
        destName: name,
        file: new File([blob], name, {type: blob.type}),
        projectId,
    })
    await deleteMountPath({mount, path, projectId})
}
