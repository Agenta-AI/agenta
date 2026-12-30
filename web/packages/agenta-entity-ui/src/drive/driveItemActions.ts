/** What an item of the drive offers besides its writes: copy its path, download it. */
import {useCallback} from "react"

import {downloadMountArchive, driveDir, type SessionDriveData} from "@agenta/entities/drive"
import {createT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {projectIdAtom} from "@agenta/shared/state"
import {message} from "@agenta/ui/app-message"
import {useAtomValue} from "jotai"

import {useDriveFileDownload} from "./useDriveFileDownload"

// Toasts fire from callbacks, outside render.
const tNow = createT(driveExplorerCatalog)

/** A `copy(text, successMessage?)` bound to the themed message toast (the kit service so it renders
 * correctly in dark mode). The generic primitive behind {@link useCopyDrivePath}; the drawer header
 * reuses it for the drive/owner ids. */
export function useCopyText(): (text: string, successMessage?: string) => void {
    return useCallback(
        (text: string, successMessage?: string) => {
            if (!text || !navigator.clipboard) return
            navigator.clipboard.writeText(text).then(
                () => void message.success(successMessage ?? tNow("entityUi.driveExplorer.copied")),
                () => void message.error(tNow("entityUi.driveExplorer.couldNotCopy")),
            )
        },
        [],
    )
}

/** A `copyPath(path)` bound to the themed message toast — call ONCE per view and pass down to the
 * items, so thousands of virtualized tiles don't each open a message context. */
export function useCopyDrivePath(): (path: string) => void {
    const copy = useCopyText()
    return useCallback(
        (path: string) => copy(path, tNow("entityUi.driveExplorer.pathCopied")),
        [copy],
    )
}

/** The archive of a presented folder: the mount that backs it, plus every drive folded in
 * below it (the `drives/` folder holds them). The API keeps the source folder in each member path
 * (`drives/notes.md`), so each drive goes under its full folder, `drives/<slug>/`. */
export const folderArchiveMounts = (
    drive: Pick<SessionDriveData, "resolveMount" | "otherDrives">,
    path: string,
): {mountId: string; prefix: string; path: string}[] => {
    const resolved = drive.resolveMount(path)
    const out = resolved?.mount
        ? [{mountId: resolved.mount.id, prefix: "", path: resolved.path}]
        : []
    for (const other of drive.otherDrives ?? []) {
        const dir = driveDir(other.slug)
        if (path && dir.startsWith(`${path}/`))
            out.push({mountId: other.mount.id, prefix: dir, path: ""})
    }
    return out
}

/** A `download(presentedPath, isFolder)` for a drive item — a single file via the bytes endpoint, a
 * folder as a scoped zip via the streaming archive. Resolves which mount (cwd / agent-files) backs
 * the path. Call ONCE per view; pass down to the context menus (`onDownload`). Themed toast. */
export function useDriveItemDownload(
    drive: SessionDriveData,
): (path: string, isFolder: boolean) => void {
    const projectId = useAtomValue(projectIdAtom)
    const downloadFile = useDriveFileDownload()
    return useCallback(
        (path: string, isFolder: boolean) => {
            const resolved = drive.resolveMount(path)
            const mounts = isFolder ? folderArchiveMounts(drive, path) : []
            if (!resolved?.mount && !mounts.length) return
            const name = path.split("/").pop() || "download"
            const key = `drive-download:${path}`
            void (async () => {
                if (!isFolder) {
                    if (resolved?.mount) await downloadFile(resolved.mount, resolved.path)
                    return
                }
                message.open({
                    type: "loading",
                    key,
                    content: tNow("entityUi.driveExplorer.preparingDownload"),
                    duration: 0,
                })
                const result = await downloadMountArchive({
                    mounts,
                    projectId,
                    filename: `${name}.zip`,
                })
                if (result.cancelled) message.destroy(key)
                else
                    message.open(
                        result.ok
                            ? {
                                  type: "success",
                                  key,
                                  content: tNow("entityUi.driveExplorer.downloadReady"),
                              }
                            : {
                                  type: "error",
                                  key,
                                  content:
                                      result.error ?? tNow("entityUi.driveExplorer.downloadFailed"),
                              },
                    )
            })()
        },
        [drive, projectId, downloadFile],
    )
}
