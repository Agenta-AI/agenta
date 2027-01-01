import {useMemo, useState} from "react"

import {
    DRIVE_CODE_EDIT_CAP,
    DRIVE_MARKDOWN_EDIT_CAP,
    nameOf,
    resolveDriveFileKind,
    useDriveFileEditor,
} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import type {PaneMenuItem} from "@agenta/ui/pane"
import dynamic from "next/dynamic"

import {DriveReadOnlyText} from "./DriveReadOnlyText"
import {
    type DriveBodyChrome,
    type DriveFileBodyProps,
    PLAIN_CHROME,
    useDriveBodyChrome,
} from "./openFile"
import {usePreviewCommentSession} from "./previewCommentMode"
import {NoPreview} from "./previews/NoPreview"
import {isOverCap} from "./previews/previewCaps"
import {PreviewLoadError} from "./previews/PreviewLoadError"
import {LinesSkeleton} from "./previews/PreviewSkeleton"
import {usePreviewText} from "./previews/usePreviewText"
import {useRetryDriveFile} from "./previews/useRetryDriveFile"
import {useDriveSaveToasts, useLeftUnsavedToast} from "./useDriveSaveToasts"

// The Lexical graph loads only when an editable file opens.
const DriveMarkdownEditor = dynamic(
    () => import("./DriveMarkdownEditor").then((m) => m.DriveMarkdownEditor),
    {ssr: false, loading: () => <LinesSkeleton toolbar />},
)
const DriveCodeEditor = dynamic(() => import("./DriveCodeEditor").then((m) => m.DriveCodeEditor), {
    ssr: false,
    loading: () => <LinesSkeleton />,
})

export type DriveTextFileProps = DriveFileBodyProps & {
    /** Rows above the file's own rows in More. Memoized. */
    menu?: readonly PaneMenuItem[]
}

const NO_MENU: readonly PaneMenuItem[] = []

/** The rich editor writes the whole file again, which breaks the JSX of an .mdx file. */
const isProse = (path: string) => resolveDriveFileKind(path) === "markdown" && !/\.mdx$/i.test(path)

/** An open markdown, code or plain text file: its editor, or its read view. */
export function DriveTextFile(props: DriveTextFileProps) {
    const {file, access} = props
    const fileKey = `${file.mount?.id ?? ""}:${file.path}`
    // The first known size decides: text that grows past a limit keeps its editor.
    const [opened, setOpened] = useState({fileKey, size: file.size})
    if (opened.fileKey !== fileKey || (opened.size === undefined && file.size !== undefined))
        setOpened({fileKey, size: file.size})
    const size = opened.size ?? 0
    if (isOverCap(resolveDriveFileKind(file.path), size)) return <TooLargeText {...props} />
    if (access === "read" || !file.mount) return <ReadText {...props} />
    if (size > (isProse(file.path) ? DRIVE_MARKDOWN_EDIT_CAP : DRIVE_CODE_EDIT_CAP))
        return <ReadText {...props} tooLargeToEdit />
    return <EditableText key={fileKey} {...props} fileKey={fileKey} />
}

/** What the API puts in place of bytes that are not UTF-8. */
const LOST_BYTES = "\uFFFD"

/** An edit writes the whole file, so one that is not UTF-8 would lose its bytes: it is read only. */
function EditableText(props: DriveTextFileProps & {fileKey: string}) {
    const {text} = usePreviewText(props.file)
    // The first text decides: later ones can hold the character because someone typed it.
    const [lost, setLost] = useState<boolean | null>(null)
    if (lost === null && text !== null) setLost(text.includes(LOST_BYTES))
    return lost ? <ReadText {...props} notText /> : <EditText {...props} />
}

function TooLargeText({file, menu = NO_MENU}: DriveTextFileProps) {
    useDriveBodyChrome(useMemo<DriveBodyChrome>(() => ({...PLAIN_CHROME, menu}), [menu]))
    return <NoPreview file={file} reason="too-large" />
}

function ReadText({
    file,
    menu = NO_MENU,
    onNavigate,
    linkExists,
    tooLargeToEdit = false,
    notText = false,
}: DriveTextFileProps & {tooLargeToEdit?: boolean; notText?: boolean}) {
    const t = useT(drivePreviewCatalog)
    const source = usePreviewText(file)
    const session = usePreviewCommentSession()
    const comment = session !== null && !source.failed && !tooLargeToEdit ? "on" : "off"
    const readOnlyReason = tooLargeToEdit
        ? t("entityUi.drivePreview.tooLargeToEdit")
        : notText
          ? t("entityUi.drivePreview.notTextToEdit")
          : null
    useDriveBodyChrome(
        useMemo<DriveBodyChrome>(
            () => ({...PLAIN_CHROME, menu, comment, readOnlyReason}),
            [menu, comment, readOnlyReason],
        ),
    )
    return (
        <DriveReadOnlyText
            file={file}
            kind={resolveDriveFileKind(file.path)}
            source={source}
            onNavigate={onNavigate}
            linkExists={linkExists}
        />
    )
}

function EditText({
    file,
    fileKey,
    menu = NO_MENU,
    onNavigate,
    linkExists,
}: DriveTextFileProps & {fileKey: string}) {
    const name = nameOf(file.path)
    const editor = useDriveFileEditor(file.mount, file.path, useLeftUnsavedToast(name))
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const session = usePreviewCommentSession()
    const {load, flush, discard} = editor
    const failed = load !== "ready" && (retrying || load === "failed")
    const saving = editor.save === "saving"
    const comment = session !== null && !failed ? "on" : "off"
    useDriveBodyChrome(
        useMemo<DriveBodyChrome>(
            () => ({...PLAIN_CHROME, menu, comment, saving, draft: {flush, discard}}),
            [menu, comment, saving, flush, discard],
        ),
    )
    useDriveSaveToasts(editor, fileKey, name)
    const onSave = () => void flush()

    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    const prose = isProse(file.path)
    if (load === "loading") return <LinesSkeleton toolbar={prose} />
    return prose ? (
        <DriveMarkdownEditor
            file={file}
            onSave={onSave}
            onNavigate={onNavigate}
            linkExists={linkExists}
        />
    ) : (
        <DriveCodeEditor file={file} onSave={onSave} />
    )
}
