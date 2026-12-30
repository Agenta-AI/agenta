/** The Files pane's write verbs bound to one drive: resolve the mount, run, refresh; a failure toasts. */
import {useCallback, useMemo, useRef} from "react"

import {
    AGENT_FILES_DIR,
    createMountFolder,
    deleteMountPath,
    DRIVES_DIR,
    fileOrigin,
    joinPath,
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

/** Mount roots (the root, `agent-files/`, `drives/<slug>/`), the `drives/` folder that holds them
 * and read drives are never renamed or deleted. */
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
            write: (target: {mount: Mount; path: string}) => Promise<unknown>,
        ): Promise<boolean> => {
            const resolved = driveRef.current.resolveMount(presentedPath)
            if (!resolved?.mount || resolved.readOnly) {
                refuse(parentOf(presentedPath))
                return false
            }
            try {
                await write({mount: resolved.mount, path: resolved.path})
            } catch (error) {
                show({
                    kind: "error",
                    text:
                        error instanceof Error
                            ? error.message
                            : tNow("entityUi.driveBrowser.somethingWentWrong"),
                })
                return false
            }
            // A refetch that fails does not undo the write.
            await refreshMountListing(queryClient, projectId).catch(() => undefined)
            return true
        },
        [projectId, queryClient, show, refuse],
    )

    return useMemo<DriveWrites>(
        () => ({
            create: (item, at) =>
                run(at, ({mount, path}) =>
                    item === "folder"
                        ? createMountFolder({mount, path, projectId})
                        : saveMountText({mount, path, projectId, text: ""}),
                ),
            renameFile: (at, name) => {
                const sibling = joinPath(parentOf(at), name)
                const toPath = driveRef.current.resolveMount(sibling)?.path ?? sibling
                return run(at, ({mount, path}) => moveMountFile({mount, path, projectId, toPath}))
            },
            renameEmptyFolder: (at, name) =>
                run(joinPath(parentOf(at), name), async ({mount, path}) => {
                    await createMountFolder({mount, path, projectId})
                    const old = driveRef.current.resolveMount(at)
                    if (old?.mount)
                        await deleteMountPath({mount: old.mount, path: old.path, projectId})
                }),
            remove: (at) =>
                run(at, ({mount, path}) => deleteMountPath({mount, path, projectId})),
            canChange: (at) => canMoveOrDelete(drive, at),
            refuse,
        }),
        [run, projectId, drive, refuse],
    )
}
