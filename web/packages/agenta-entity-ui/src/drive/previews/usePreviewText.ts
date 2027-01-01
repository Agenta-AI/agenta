import {useDriveFileText} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"

import {useRetryDriveFile} from "./useRetryDriveFile"

/** A file's saved text; null while it loads and when it did not load. */
export const usePreviewText = (file: DriveOpenFile) => {
    const {data, isPending} = useDriveFileText(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const text = typeof data === "string" ? data : null
    return {text, retry, retrying, failed: retrying || (!isPending && text === null)}
}

export type PreviewText = ReturnType<typeof usePreviewText>
