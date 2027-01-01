/** The Files pane's write verbs bound to one drive: resolve the mount, run, refresh; a failure toasts. */
import {useCallback, useMemo, useRef} from "react"

import {
    AGENT_FILES_DIR,
    createMountFolder,
    deleteMountPath,
    DRIVES_DIR,
    fileOrigin,
    joinPath,
    mountFolderNames,
    moveMountFile,
    nameOf,
    parentOf,
    refreshMountListing,
    saveMountText,
    type SessionDriveData,
} from "@agenta/entities/drive"
import type {Mount} from "@agenta/entities/session"
import {createT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {projectIdAtom} from "@agenta/shared/state"
import {usePaneToast} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"

/** Not for a mount root, the folder that holds the drives, or a read drive. */
export const canMoveOrDelete = (
    drive: Pick<SessionDriveData, "resolveMount" | "otherDrives">,
    presentedPath: string,
): boolean => {
    if (["", AGENT_FILES_DIR, DRIVES_DIR].includes(presentedPath)) return false
    if (fileOrigin(presentedPath, drive.otherDrives) !== "drive") return true
    const resolved = drive.resolveMount(presentedPath)
    return Boolean(resolved && resolved.path !== "" && !resolved.readOnly)
}

// Toasts fire from callbacks, outside render.
const tNow = createT(driveExplorerCatalog, driveBrowserCatalog)

const folderName = (folder: string) => nameOf(folder) || tNow("entityUi.driveExplorer.allFiles")

export interface DriveWrites {
    /** Every verb resolves true once the listing shows the change. */
    create: (item: "folder" | "file", path: string) => Promise<boolean>
    renameFile: (path: string, name: string) => Promise<boolean>
    /** There is no move for folders: an empty one is made again under its new name. */
    renameEmptyFolder: (path: string, name: string) => Promise<boolean>
    remove: (path: string) => Promise<boolean>
    canChange: (path: string) => boolean
    /** The folder takes no write. */
    refuse: (folder: string) => void
}

class NameTaken extends Error {}

const renameFailed = (path: string) =>
    tNow("entityUi.driveBrowser.couldNotRename", {name: nameOf(path)})

export function useDriveWrites(drive: SessionDriveData): DriveWrites {
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const queryClient = useAtomValue(queryClientAtom)
    const {show} = usePaneToast()
    // A delete confirmed later writes through the drive as it is then (a drive set to read).
    const driveRef = useRef(drive)
    driveRef.current = drive

    const refuse = useCallback(
        (folder: string) =>
            void show({
                kind: "error",
                text: tNow("entityUi.driveBrowser.cannotAddTo", {name: folderName(folder)}),
            }),
        [show],
    )
    const run = useCallback(
        async (
            presentedPath: string,
            failText: string,
            write: (target: {mount: Mount; path: string}) => Promise<unknown>,
        ): Promise<boolean> => {
            const resolved = driveRef.current.resolveMount(presentedPath)
            if (!resolved?.mount || resolved.readOnly) {
                refuse(parentOf(presentedPath))
                return false
            }
            let done = true
            try {
                await write({mount: resolved.mount, path: resolved.path})
            } catch (error) {
                const taken = error instanceof NameTaken
                show({
                    kind: "error",
                    text: taken ? tNow("entityUi.driveBrowser.nameTaken") : failText,
                })
                done = false
            }
            // Also after a failure: half of a rename can have run.
            await refreshMountListing(queryClient, projectId)
            return done
        },
        [projectId, queryClient, show, refuse],
    )

    // The filters can hide an entry of that name, and a write replaces it.
    const checkFree = useCallback(
        async (mount: Mount, path: string) => {
            const names = await mountFolderNames({mount, path: parentOf(path), projectId})
            if (names.includes(nameOf(path))) throw new NameTaken()
        },
        [projectId],
    )

    return useMemo<DriveWrites>(
        () => ({
            create: (item, at) =>
                run(
                    at,
                    tNow("entityUi.driveBrowser.couldNotCreate", {name: nameOf(at)}),
                    async ({mount, path}) => {
                        await checkFree(mount, path)
                        await (item === "folder"
                            ? createMountFolder({mount, path, projectId})
                            : saveMountText({mount, path, projectId, text: ""}))
                    },
                ),
            renameFile: (at, name) => {
                const sibling = joinPath(parentOf(at), name)
                const toPath = driveRef.current.resolveMount(sibling)?.path ?? sibling
                return run(at, renameFailed(at), async ({mount, path}) => {
                    await checkFree(mount, toPath)
                    await moveMountFile({mount, path, projectId, toPath})
                })
            },
            renameEmptyFolder: (at, name) =>
                run(joinPath(parentOf(at), name), renameFailed(at), async ({mount, path}) => {
                    const old = driveRef.current.resolveMount(at)
                    if (!old?.mount) throw new Error("The folder has no mount")
                    const from = {mount: old.mount, path: old.path, projectId}
                    // The delete takes what is inside with it.
                    if ((await mountFolderNames(from)).length)
                        throw new Error("The folder has files")
                    await checkFree(mount, path)
                    await createMountFolder({mount, path, projectId})
                    await deleteMountPath(from)
                }),
            remove: (at) =>
                run(
                    at,
                    tNow("entityUi.driveBrowser.couldNotDelete", {name: nameOf(at)}),
                    ({mount, path}) => deleteMountPath({mount, path, projectId}),
                ),
            canChange: (at) => canMoveOrDelete(drive, at),
            refuse,
        }),
        [run, checkFree, projectId, drive, refuse],
    )
}
