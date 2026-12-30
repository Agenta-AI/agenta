import {useCallback, useState} from "react"

import {useDriveFileBlob, useDriveFileVersion} from "../driveFileSource"
import {OfficeViewerFrame} from "../officeViewer/OfficeViewerFrame"
import type {OfficeViewerKind} from "../officeViewer/protocol"
import type {DriveOpenFile} from "../openFile"
import {previewTarget} from "../previewCommentMode"

import {NoPreview} from "./NoPreview"
import {isOverCap} from "./previewCaps"
import {PreviewLoadError} from "./PreviewLoadError"
import {LinesSkeleton} from "./PreviewSkeleton"
import {usePreviewChrome} from "./usePreviewChrome"
import {useRetryDriveFile} from "./useRetryDriveFile"

/** A DOCX or PPTX in the sandboxed viewer frame; a new file version mounts a fresh frame. */
export const OfficePreview = ({file, kind}: {file: DriveOpenFile; kind: OfficeViewerKind}) => {
    const version = useDriveFileVersion(file.mount, file.path)
    const {blob, isPending, failed: unread} = useDriveFileBlob(file.mount, file.path, version)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const [failedBlob, setFailedBlob] = useState<Blob | null>(null)
    const onFailed = useCallback(() => setFailedBlob(blob), [blob])
    const failed = retrying || unread
    const noPreview =
        blob === null
            ? null
            : isOverCap(kind, blob.size)
              ? "too-large"
              : failedBlob === blob
                ? "unreadable"
                : null
    usePreviewChrome({commentable: !failed && !noPreview})

    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    if (noPreview) return <NoPreview file={file} reason={noPreview} />
    if (isPending || !blob) return <LinesSkeleton />
    return (
        <OfficeViewerFrame
            key={version}
            kind={kind}
            blob={blob}
            onFailed={onFailed}
            placeholder={<LinesSkeleton />}
            target={previewTarget(file.path, file.displayPath, file.mount?.id)}
        />
    )
}
