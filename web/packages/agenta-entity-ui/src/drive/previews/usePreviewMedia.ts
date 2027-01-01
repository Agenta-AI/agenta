import {useState} from "react"

import {useDriveMediaSrc} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"

import {useRetryDriveFile} from "./useRetryDriveFile"

/** The source of an image, a sound or a video. `broken`: the bytes came, and do not decode. */
export const usePreviewMedia = (file: DriveOpenFile) => {
    const {src, failed, onError} = useDriveMediaSrc(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
    const broken = src !== null && brokenSrc === src
    return {
        src,
        broken,
        failed: !broken && (retrying || failed),
        retry,
        retrying,
        onError: () => {
            // An object URL holds bytes that are here already: its error is not a failed fetch.
            if (src?.startsWith("blob:")) setBrokenSrc(src)
            else onError()
        },
    }
}
