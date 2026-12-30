import type {DriveFileKind} from "@agenta/entities/drive"

import {useDriveFileBlob, useDriveFileVersion} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"

import {isOverCap} from "./previewCaps"
import {useRetryDriveFile} from "./useRetryDriveFile"

/** The bytes of a file that a viewer draws. `blob` is null while they load or are too many. */
export const usePreviewBlob = (file: DriveOpenFile, kind: DriveFileKind) => {
    const version = useDriveFileVersion(file.mount, file.path)
    const {blob, failed} = useDriveFileBlob(file.mount, file.path, version)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    // The blob's own size: an attachment comes with no size to check first.
    const tooLarge = blob !== null && isOverCap(kind, blob.size)
    return {
        blob: tooLarge ? null : blob,
        tooLarge,
        version,
        failed: retrying || failed,
        retry,
        retrying,
    }
}
