import type {ReactNode} from "react"

import {resolveDriveFileKind} from "@agenta/entities/drive"
import {motion} from "motion/react"

import {DriveFilePreview} from "./DriveFilePreview"
import {DriveTextFile} from "./DriveTextFile"
import {DriveHtmlFile} from "./htmlApp/DriveHtmlFile"
import type {DriveFileBodyProps} from "./openFile"

const FADE = {duration: 0.12}

const FileBody = (props: DriveFileBodyProps): ReactNode => {
    const {file, onNavigate, linkExists} = props
    const kind = resolveDriveFileKind(file.path)
    switch (kind) {
        case "html":
            return <DriveHtmlFile {...props} />
        case "markdown":
        case "text":
        case "code":
        case "json":
            return <DriveTextFile {...props} />
        case "csv":
        case "image":
        case "pdf":
        case "audio":
        case "video":
        case "spreadsheet":
        case "document":
        case "presentation":
        case "other":
            return (
                <DriveFilePreview
                    key={`${file.mount?.id ?? ""}:${file.path}`}
                    file={file}
                    onNavigate={onNavigate}
                    linkExists={linkExists}
                />
            )
    }
}

/** The body of an open file: an app, an editor or a preview. Another kind fades in. */
export function DriveFileView(props: DriveFileBodyProps) {
    return (
        <motion.div
            key={resolveDriveFileKind(props.file.path)}
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            transition={FADE}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
            <FileBody {...props} />
        </motion.div>
    )
}
