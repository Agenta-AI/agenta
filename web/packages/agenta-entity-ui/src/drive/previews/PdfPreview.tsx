import {nameOf} from "@agenta/entities/drive"

import {useDriveObjectUrl} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"

import {PreviewLoadError} from "./PreviewLoadError"
import {BlockSkeleton} from "./PreviewSkeleton"
import {usePreviewChrome} from "./usePreviewChrome"
import {useRetryDriveFile} from "./useRetryDriveFile"

/** The page only: the header above it has the name and Download. */
const VIEW = "#toolbar=0&navpanes=0"

/** A PDF in the browser's own viewer. */
export const PdfPreview = ({file}: {file: DriveOpenFile}) => {
    const {url, isPending, failed} = useDriveObjectUrl(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    usePreviewChrome({commentable: false})
    if (retrying || failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    return (
        <div
            aria-busy={isPending}
            className="flex min-h-0 flex-1 items-center justify-center bg-muted"
        >
            {url ? (
                <embed
                    src={`${url}${VIEW}`}
                    type="application/pdf"
                    title={nameOf(file.path)}
                    className="size-full"
                />
            ) : (
                <div className="flex w-full justify-center p-4">
                    <BlockSkeleton shape="page" />
                </div>
            )}
        </div>
    )
}
