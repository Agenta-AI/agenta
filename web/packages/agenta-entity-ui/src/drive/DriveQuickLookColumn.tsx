import type {ReactNode} from "react"

import {type DriveFileKind, resolveDriveFileKind} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {FileName} from "@agenta/ui/composed"
import {DownloadSimpleIcon} from "@agenta/ui/icons"
import {PaneIconButton} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {motion, useReducedMotion} from "motion/react"

import {DriveFileInformation} from "./DriveFileInformation"
import {useDriveDownload, useDriveFileText, useDriveMediaSrc} from "./driveFileSource"
import {driveFileIcon} from "./driveIcons"
import type {DriveOpenFile} from "./openFile"
import {isOverCap} from "./previews/previewCaps"

/** The first lines come with the whole file, so a long one shows its icon. */
const LINES_CAP = 256 * 1024
const LINES = 8

const PAGE =
    "box-border h-33 w-full overflow-hidden rounded-xs shadow-[0_0_0_1px_var(--border-muted)]"

const IconHead = ({file}: {file: DriveOpenFile}) => (
    <div className="box-border flex h-33 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        {driveFileIcon(file.path, 48, "text-current")}
    </div>
)

const ImageHead = ({file}: {file: DriveOpenFile}) => {
    const {src, failed, onError} = useDriveMediaSrc(file.mount, file.path)
    if (failed) return <IconHead file={file} />
    return (
        <div className={`${PAGE} flex items-center justify-center bg-logo-ground`}>
            {/* An authenticated or object URL; next/image can optimize neither. */}
            {src ? (
                <img src={src} alt="" onError={onError} className="size-full object-contain" />
            ) : null}
        </div>
    )
}

interface HeadLine {
    text: string
    heading: boolean
}

const firstLines = (text: string, kind: DriveFileKind): HeadLine[] => {
    if (kind !== "markdown")
        return text
            .split("\n", LINES)
            .map((line) => ({text: line.slice(0, 200) || " ", heading: false}))
    return text
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
        .split("\n")
        .filter((line) => line.trim())
        .slice(0, LINES)
        .map((line) => ({
            text: line.replace(/^#{1,6}\s+/, "").replace(/\*\*|__|`/g, ""),
            heading: /^#{1,6}\s/.test(line),
        }))
}

const TextHead = ({file, kind}: {file: DriveOpenFile; kind: DriveFileKind}) => {
    const {data, isPending} = useDriveFileText(file.mount, file.path)
    if (!isPending && !data) return <IconHead file={file} />
    const prose = kind === "markdown"
    return (
        <div
            aria-hidden
            className={`${PAGE} flex flex-col bg-background p-3 text-caption font-normal text-foreground ${
                prose ? "gap-1" : "font-mono"
            }`}
        >
            {firstLines(data ?? "", kind).map(({text, heading}, i) => (
                <span
                    key={i}
                    className={`shrink-0 ${prose ? "" : "truncate whitespace-pre"} ${
                        heading ? "text-meta font-medium" : ""
                    }`}
                >
                    {text}
                </span>
            ))}
        </div>
    )
}

const FileHead = ({file}: {file: DriveOpenFile}): ReactNode => {
    const kind = resolveDriveFileKind(file.path)
    switch (kind) {
        case "image":
            return isOverCap(kind, file.size ?? 0) ? (
                <IconHead file={file} />
            ) : (
                <ImageHead file={file} />
            )
        case "markdown":
        case "text":
        case "code":
        case "json":
        case "html":
        case "csv":
            return (file.size ?? 0) > LINES_CAP ? (
                <IconHead file={file} />
            ) : (
                <TextHead file={file} kind={kind} />
            )
        case "pdf":
        case "audio":
        case "video":
        case "spreadsheet":
        case "document":
        case "presentation":
        case "other":
            return <IconHead file={file} />
    }
}

/** Beside the list on a full page: a look at the selected file, Download, Open and its information. */
export function DriveQuickLookColumn({file, onOpen}: {file: DriveOpenFile; onOpen: () => void}) {
    const t = useT(drivePreviewCatalog, commonCatalog)
    const download = useDriveDownload(file.mount, file.path)
    const still = useReducedMotion()
    const name = file.displayPath.split("/").pop() ?? file.displayPath
    return (
        <motion.aside
            aria-label={name}
            initial={still ? {opacity: 0} : {x: "100%"}}
            animate={still ? {opacity: 1} : {x: 0}}
            transition={{duration: still ? 0.12 : 0.2, ease: "easeOut"}}
            className="box-border flex h-full w-panel-side shrink-0 flex-col overflow-y-auto border-0 border-l border-solid border-border-muted bg-background"
        >
            <div className="shrink-0 px-4 pt-4">
                <FileHead key={`${file.mount?.id ?? ""}:${file.path}`} file={file} />
            </div>
            <div className="flex shrink-0 items-center gap-2 px-4 py-3">
                <FileName
                    name={name}
                    className="flex-1 text-body font-medium leading-5.5 text-foreground"
                />
                <div className="flex shrink-0 items-center gap-1">
                    <PaneIconButton
                        label={t("entityUi.drivePreview.download")}
                        onClick={download}
                    >
                        <DownloadSimpleIcon />
                    </PaneIconButton>
                    <Button variant="outline" size="sm" onClick={onOpen}>
                        {t("common.open")}
                    </Button>
                </div>
            </div>
            <div className="border-0 border-t border-solid border-border-muted">
                <DriveFileInformation file={file} place="column" />
            </div>
        </motion.aside>
    )
}
