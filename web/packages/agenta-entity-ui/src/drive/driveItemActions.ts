/** What an item of the drive offers besides its writes: copy its path, download it. */
import {useCallback} from "react"

import {downloadMountArchive, driveDir, type SessionDriveData} from "@agenta/entities/drive"
import {createT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {projectIdAtom} from "@agenta/shared/state"
import {message} from "@agenta/ui/app-message"
import {copyToClipboard} from "@agenta/ui/utils"
import {useAtomValue} from "jotai"

import {useDriveFileDownload} from "./useDriveFileDownload"

// Toasts fire from callbacks, outside render.
const tNow = createT(driveExplorerCatalog)

/** `copy(text, successMessage)`; a toast tells the result. */
export const useCopyText = () =>
    useCallback(async (text: string, successMessage: string) => {
        if (await copyToClipboard(text)) message.success(successMessage)
        else message.error(tNow("entityUi.driveExplorer.couldNotCopy"))
    }, [])

export function useCopyDrivePath(): (path: string) => void {
    const copy = useCopyText()
    return useCallback(
        (path: string) => void copy(path, tNow("entityUi.driveExplorer.pathCopied")),
        [copy],
    )
}

/** The mounts in a folder's archive: its own, and each drive below it under `drives/<slug>/`. */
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

/** Downloads a file, or a folder as a zip. */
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
