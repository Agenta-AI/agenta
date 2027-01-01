import type {ReactNode} from "react"

import {type DriveFileKind, resolveDriveFileKind} from "@agenta/entities/drive"

import {DriveReadOnlyText} from "./DriveReadOnlyText"
import type {DriveOpenFile} from "./openFile"
import {CsvPreview} from "./previews/CsvPreview"
import {ImagePreview} from "./previews/ImagePreview"
import {MediaPreview} from "./previews/MediaPreview"
import {NoPreview, type NoPreviewReason} from "./previews/NoPreview"
import {OfficePreview} from "./previews/OfficePreview"
import {PdfPreview} from "./previews/PdfPreview"
import {isOverCap} from "./previews/previewCaps"
import {SpreadsheetPreview} from "./previews/SpreadsheetPreview"
import {usePreviewChrome} from "./previews/usePreviewChrome"
import {usePreviewText} from "./previews/usePreviewText"

export interface DriveFilePreviewProps {
    file: DriveOpenFile
    /** For a file whose media type is known (an attachment). Default: by the extension. */
    kind?: DriveFileKind
    onNavigate?: (path: string) => void
    linkExists?: (path: string) => boolean
}

const StaticNoPreview = ({file, reason}: {file: DriveOpenFile; reason: NoPreviewReason}) => {
    usePreviewChrome({commentable: false})
    return <NoPreview file={file} reason={reason} />
}

const TextPreview = (props: DriveFilePreviewProps & {kind: DriveFileKind}) => {
    const source = usePreviewText(props.file)
    usePreviewChrome({commentable: !source.failed})
    return <DriveReadOnlyText {...props} source={source} />
}

/** What a file looks like, read only. Text files in the Files pane open in `DriveTextFile`. */
export function DriveFilePreview(props: DriveFilePreviewProps): ReactNode {
    const {file} = props
    const kind = props.kind ?? resolveDriveFileKind(file.path)
    if (file.size !== undefined && isOverCap(kind, file.size))
        return <StaticNoPreview file={file} reason="too-large" />
    switch (kind) {
        case "markdown":
        case "text":
        case "code":
        case "json":
        case "html":
            return <TextPreview {...props} kind={kind} />
        case "csv":
            return <CsvPreview file={file} />
        case "image":
            return <ImagePreview file={file} />
        case "pdf":
            return <PdfPreview file={file} />
        case "audio":
        case "video":
            return <MediaPreview file={file} kind={kind} />
        case "spreadsheet":
            return <SpreadsheetPreview file={file} />
        case "document":
        case "presentation":
            return <OfficePreview file={file} kind={kind} />
        case "other":
            return <StaticNoPreview file={file} reason="kind" />
    }
}
