import {useCallback, useState} from "react"

import {OfficeViewerFrame} from "../officeViewer/OfficeViewerFrame"
import type {OfficeViewerKind} from "../officeViewer/protocol"
import type {DriveOpenFile} from "../openFile"
import {previewTarget} from "../previewCommentMode"

import {NoPreview} from "./NoPreview"
import {PreviewLoadError} from "./PreviewLoadError"
import {LinesSkeleton} from "./PreviewSkeleton"
import {usePreviewBlob} from "./usePreviewBlob"
import {usePreviewChrome} from "./usePreviewChrome"

/** A DOCX or PPTX in the sandboxed viewer frame; a new file version mounts a fresh frame. */
export const OfficePreview = ({file, kind}: {file: DriveOpenFile; kind: OfficeViewerKind}) => {
    const {blob, tooLarge, version, failed, retry, retrying} = usePreviewBlob(file, kind)
    const [failedBlob, setFailedBlob] = useState<Blob | null>(null)
    const onFailed = useCallback(() => setFailedBlob(blob), [blob])
    const unreadable = blob !== null && failedBlob === blob
    const noPreview = tooLarge ? "too-large" : unreadable ? "unreadable" : null
    usePreviewChrome({commentable: !failed && !noPreview})

    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    if (noPreview) return <NoPreview file={file} reason={noPreview} />
    if (!blob) return <LinesSkeleton />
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
