/**
 * useDriveUploads: everything about files the drive does not hold YET. The in-flight uploads (as
 * synthetic tree files, so each shows in place in its destination folder), the drag and drop, and
 * the STAGED files of the composer (unwritten until the person picks a folder for them).
 *
 * Called ABOVE the tree pipeline: `uploadFiles` is an input to its build.
 */
import {useCallback, useEffect, useMemo, useRef} from "react"

import {type MountFile} from "@agenta/entities/session"

import {joinPath} from "./driveTreeView"
import {type DroppedFile} from "./dropEntries"
import {useDriveDrop} from "./useDriveDrop"
import {fileKey, type MountUploadItem, useMountUpload} from "./useMountUpload"
import {type SessionDriveData} from "./useSessionDrive"

const NO_FILES: DroppedFile[] = []

/** Can the drive write into this presented folder: a mount backs it and it is not a read drive. */
export const canWriteAt = (drive: Pick<SessionDriveData, "resolveMount">, folder: string) => {
    const target = drive.resolveMount(folder)
    return Boolean(target) && !target?.readOnly
}

const uploadPath = (item: MountUploadItem) => joinPath(item.presentedFolder, item.relativePath)

export function useDriveUploads({
    drive,
    enabled,
    openFolder,
    stagedFiles = NO_FILES,
    onStagedChange,
    onUploaded,
    onRefused,
}: {
    drive: SessionDriveData
    /** Off: a phone, or a host that only reads. */
    enabled: boolean
    /** A drag held over a folder opens it. */
    openFolder: (path: string) => void
    stagedFiles?: DroppedFile[]
    onStagedChange?: (files: DroppedFile[]) => void
    /** The writes of a batch landed, at their presented paths (see `useUploadReveal`). */
    onUploaded: (paths: string[]) => void
    /** The folder takes no write. */
    onRefused: (folder: string) => void
}) {
    const {items, upload, retry, dismiss} = useMountUpload(onUploaded)
    const uploadFiles = useMemo<MountFile[]>(
        () => items.map((item) => ({path: uploadPath(item), size: item.size, mtime: Date.now()})),
        [items],
    )
    const uploadByPath = useMemo(
        () => new Map(items.map((item) => [uploadPath(item), item])),
        [items],
    )
    // A session whose only writable drive is a drive under `drives/` has no primary mount.
    const canUpload = enabled && (!!drive.mount || Boolean(drive.otherDrives?.length))
    const uploadInto = useCallback(
        (files: DroppedFile[], folder: string) => {
            const target = drive.resolveMount(folder)
            if (!target || target.readOnly) return onRefused(folder)
            upload(files, {
                mount: target.mount,
                destFolder: target.path,
                presentedFolder: folder,
            })
        },
        [drive, upload, onRefused],
    )
    const canDropAt = useCallback((folder: string) => canWriteAt(drive, folder), [drive])
    const drop = useDriveDrop({
        enabled: canUpload,
        canDropAt,
        onUpload: uploadInto,
        onNavigate: openFolder,
    })

    // A file in flight (or failed) is never ALSO staged.
    const staged = canUpload ? stagedFiles : NO_FILES
    const onStagedRef = useRef(onStagedChange)
    onStagedRef.current = onStagedChange
    useEffect(() => {
        if (!stagedFiles.length) return
        const inFlight = new Set(items.map((item) => item.key))
        const remaining = stagedFiles.filter((file) => !inFlight.has(fileKey(file)))
        if (remaining.length !== stagedFiles.length) onStagedRef.current?.(remaining)
    }, [stagedFiles, items])

    return {
        canUpload,
        /** In-flight uploads as synthetic tree files: fold these into the tree build. */
        uploadFiles,
        uploadByPath,
        uploadInto,
        drop,
        staged,
        retryUpload: retry,
        dismissUpload: dismiss,
    }
}
