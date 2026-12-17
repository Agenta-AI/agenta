import type {ReactNode} from "react"

import {presentToolPath} from "@agenta/entities/drive"
import {drivePathFromToolPath} from "@agenta/entities/session"
import {
    driveFileIcon,
    driveQuickLookAtomFamily,
    useDriveHomeSlug,
    useDriveSessionId,
} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {CardRow, FileName, SimpleTooltip} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {Button, CollapseCaret} from "@agenta/ui/ui"
import {ArrowsLeftRight, ArrowsOutSimple, FileMinus, FilePlus} from "@phosphor-icons/react"
import {useAtom, useAtomValue, useSetAtom} from "jotai"

import type {FileChange} from "../../model"
import {expandedValueAtomFamily, setExpandedAtom} from "../../state"
import {useTranscriptHost} from "../host"

import {DiffView} from "./DiffView"
import {LineCounts} from "./LineCounts"

/** What happened to the file, where that is the news; a changed file keeps its type's icon. */
const OP_ICONS: Partial<Record<FileChange["op"], ReactNode>> = {
    write: <FilePlus />,
    delete: <FileMinus />,
    rename: <ArrowsLeftRight />,
}

const splitPath = (path: string) => {
    const at = path.lastIndexOf("/")
    return {folder: at > 0 ? path.slice(0, at) : "", name: path.slice(at + 1)}
}

const useShownPath = () => {
    const homeSlug = useDriveHomeSlug()
    return (path: string) => {
        const drivePath = drivePathFromToolPath(path)
        return splitPath(drivePath ? presentToolPath(drivePath, homeSlug) : path)
    }
}

/** One file the run changed. A change that can be read opens under the row; any other opens the file. */
export const ChangedFileCard = ({change, stateKey}: {change: FileChange; stateKey: string}) => {
    const t = useT(chatTranscriptCatalog)
    const {onReload} = useTranscriptHost()
    const shown = useShownPath()
    const {folder, name} = shown(change.path)
    const sessionId = useDriveSessionId()
    const [quickLook, openQuickLook] = useAtom(driveQuickLookAtomFamily(sessionId ?? ""))
    const expanded = useAtomValue(expandedValueAtomFamily(stateKey)) ?? false
    const setExpanded = useSetAtom(setExpandedAtom)

    const diff = change.diff
    const deleted = change.op === "delete"
    const lines = diff.kind === "lines" && diff.lines.length ? diff.lines : null
    const openFile = sessionId && !deleted ? () => openQuickLook({path: change.path}) : undefined

    const detail = () => {
        switch (diff.kind) {
            case "too_large":
                return t("chat.transcript.fileTooLarge")
            case "binary":
                return t("chat.transcript.fileBinary")
            case "unreadable":
                return t("chat.transcript.fileChangeFailed")
            case "lines":
            case "none":
                break
            default: {
                const unreachable: never = diff
                return unreachable
            }
        }
        switch (change.op) {
            case "write":
                return t("chat.transcript.fileNew")
            case "edit":
                return folder ? (
                    <span className="block truncate" title={folder}>
                        {folder}
                    </span>
                ) : (
                    t("chat.transcript.fileChanged")
                )
            case "delete":
                return folder
                    ? t("chat.transcript.fileDeletedFrom", {folder})
                    : t("chat.transcript.fileDeleted")
            case "rename":
                return t("chat.transcript.fileRenamed", {name: shown(change.from ?? "").name})
            default: {
                const unreachable: never = change.op
                return unreachable
            }
        }
    }

    const openFull = openFile ? (
        <SimpleTooltip title={t("chat.transcript.openFullChange")}>
            <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("chat.transcript.openFullChange")}
                onClick={openFile}
                className="relative text-muted-foreground"
            >
                <ArrowsOutSimple size={14} />
            </Button>
        </SimpleTooltip>
    ) : null

    const end =
        diff.kind === "unreadable" ? (
            onReload ? (
                <Button variant="ghost" size="sm" className="relative -ml-2" onClick={onReload}>
                    {t("chat.transcript.tryAgain")}
                </Button>
            ) : null
        ) : (
            <>
                {lines && openFull ? (
                    <span className="ag-open-full" data-open={expanded}>
                        {openFull}
                    </span>
                ) : null}
                <span className="ag-line-counts flex">
                    <LineCounts added={change.added} removed={change.removed} />
                </span>
                {lines ? <CollapseCaret open={expanded} /> : openFull}
            </>
        )

    return (
        <CardRow
            icon={OP_ICONS[change.op] ?? driveFileIcon(name, 16, "text-current")}
            title={<FileName name={name} />}
            detail={detail()}
            end={end}
            openLabel={name}
            current={quickLook?.path === change.path}
            {...(lines
                ? {
                      onOpen: () => setExpanded({key: stateKey, value: !expanded}),
                      expanded,
                  }
                : {onOpen: diff.kind === "unreadable" ? undefined : openFile})}
        >
            {lines ? (
                <HeightCollapse open={expanded} dock lazy>
                    <DiffView lines={lines} label={name} />
                </HeightCollapse>
            ) : null}
        </CardRow>
    )
}
