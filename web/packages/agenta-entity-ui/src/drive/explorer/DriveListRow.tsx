import type {ReactNode} from "react"

import {type DriveTreeNode, nameOf, parentOf} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {FileName} from "@agenta/ui/composed"
import {CaretRightIcon, DotsIcon} from "@agenta/ui/icons"
import {PaneIconButton} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/ui"
import {LIFT} from "@agenta/ui/styles"
import {ArrowClockwiseIcon, XIcon} from "@phosphor-icons/react"

import {itemsText, kindText, modifiedText, sizeText} from "../driveFormat"
import {driveFileIcon, DriveFolderIcon} from "../driveIcons"

import {DriveNameField, type DriveNameFieldProps} from "./DriveNameField"
import {EntryMeta} from "./EntryMeta"
import {useDriveEntry} from "./useDriveEntry"

const ROW = "box-border flex h-full w-full min-w-0 items-center rounded-md px-2"
const META = "shrink-0 text-label font-normal text-muted-foreground"
/** Kind 88px, Size 56px, Modified 72px, 12px apart. */
export const COLUMNS = {kind: "w-22", size: "w-14 text-right", modified: "w-18"} as const

/** An entry that is being made: its mark and the name field. */
export function DriveDraftRow({item, field}: {item: "folder" | "file"; field: DriveNameFieldProps}) {
    return (
        <div className={cn(ROW, "gap-2")}>
            {item === "folder" ? (
                <DriveFolderIcon size={16} />
            ) : (
                driveFileIcon(field.initial, 16)
            )}
            <DriveNameField {...field} place="row" />
        </div>
    )
}

export function DriveListRow({
    node,
    depth,
    open,
    tabbable,
}: {
    node: DriveTreeNode
    depth: number
    /** Its level shows in place (full page). */
    open: boolean
    tabbable: boolean
}) {
    const t = useT(driveBrowserCatalog, driveExplorerCatalog)
    const {view, meta, selected, dropTarget, naming, dimmed, onMore, entryProps} = useDriveEntry(
        node,
        tabbable,
    )
    const {path, name, isFolder} = node
    const carets = view.page && !view.searching
    const upload = meta.kind === "upload" ? meta : null
    const failed = upload?.state.kind === "failed"
    const folderName = view.searching ? nameOf(parentOf(path)) : ""

    const more = view.touch ? null : (
        <button
            type="button"
            tabIndex={-1}
            aria-label={t("entityUi.driveBrowser.moreActionsFor", {name})}
            onClick={onMore}
            onDoubleClick={(event) => event.stopPropagation()}
            className="pointer-events-none absolute right-0 top-1/2 flex size-control-xs -translate-y-1/2 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground opacity-0 hover:text-foreground group-hover/entry:pointer-events-auto group-hover/entry:opacity-100"
        >
            <DotsIcon aria-hidden className="size-4" />
        </button>
    )
    /** The ··· takes the place of the last words. */
    const underMore = !view.touch && "group-hover/entry:invisible"

    let end: ReactNode
    if (naming) end = null
    else if (upload && failed)
        end = (
            <span role="gridcell" className={cn(META, "flex items-center gap-0.5")}>
                <span className="mr-1">
                    <EntryMeta meta={meta} />
                </span>
                <PaneIconButton
                    label={t("entityUi.driveBrowser.retry")}
                    onClick={(event) => {
                        event.stopPropagation()
                        view.retryUpload(upload.id)
                    }}
                >
                    <ArrowClockwiseIcon aria-hidden />
                </PaneIconButton>
                <PaneIconButton
                    label={t("entityUi.driveBrowser.remove")}
                    onClick={(event) => {
                        event.stopPropagation()
                        view.removeUpload(upload.id)
                    }}
                >
                    <XIcon aria-hidden />
                </PaneIconButton>
            </span>
        )
    else if (view.page)
        end = (
            <span className={cn(META, "relative flex items-center gap-3")}>
                <span role="gridcell" className={cn(COLUMNS.kind, "truncate", LIFT.label)}>
                    {view.searching
                        ? folderName || t("entityUi.driveExplorer.allFiles")
                        : isFolder
                          ? t("entityUi.driveBrowser.folder")
                          : kindText(path)}
                </span>
                <span role="gridcell" className={cn(COLUMNS.size, LIFT.label)}>
                    {upload ? (
                        <EntryMeta meta={meta} />
                    ) : isFolder ? (
                        itemsText(node.itemCount ?? node.children.length)
                    ) : (
                        sizeText(node.size ?? 0)
                    )}
                </span>
                <span role="gridcell" className={cn(COLUMNS.modified, LIFT.label, underMore)}>
                    {isFolder || upload ? null : view.isTemporary(path) ? (
                        <EntryMeta meta={{kind: "temporary"}} />
                    ) : node.modifiedAt ? (
                        modifiedText(node.modifiedAt)
                    ) : null}
                </span>
                {upload ? null : more}
            </span>
        )
    else
        end = (
            <span role="gridcell" className={cn(META, "relative flex min-w-6 justify-end")}>
                <span className={cn(LIFT.label, upload ? undefined : underMore)}>
                    <EntryMeta meta={meta} />
                </span>
                {upload ? null : more}
            </span>
        )

    return (
        <div
            {...entryProps}
            aria-level={carets ? depth + 1 : undefined}
            aria-expanded={carets && isFolder ? open : undefined}
            style={carets ? {paddingLeft: 8 + depth * 24} : undefined}
            className={cn(
                ROW,
                "ag-menu-row group/entry relative cursor-default select-none focus-ring-inset",
                view.touch && "cursor-pointer active:bg-accent",
                view.page ? "gap-3" : "gap-2",
                (selected || dropTarget) && "!bg-selected",
                dropTarget && "shadow-[inset_0_0_0_1px_var(--border-strong)]",
            )}
        >
            <span
                role="gridcell"
                className={cn("flex min-w-0 flex-1 items-center gap-2", dimmed && "opacity-60")}
            >
                {carets ? (
                    <span className="-mr-1 flex size-4 shrink-0 items-center justify-center">
                        {isFolder ? (
                            <button
                                type="button"
                                tabIndex={-1}
                                aria-label={t(
                                    open
                                        ? "entityUi.driveBrowser.collapseFolder"
                                        : "entityUi.driveBrowser.expandFolder",
                                )}
                                onClick={(event) => {
                                    event.stopPropagation()
                                    view.toggle(path)
                                }}
                                onDoubleClick={(event) => event.stopPropagation()}
                                className="flex size-4 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-muted-foreground"
                            >
                                <CaretRightIcon
                                    aria-hidden
                                    className={cn(
                                        "size-3.5 transition-transform duration-[var(--duration-base)] motion-reduce:transition-none",
                                        open && "rotate-90",
                                    )}
                                />
                            </button>
                        ) : null}
                    </span>
                ) : null}
                {isFolder ? <DriveFolderIcon open={open} size={16} /> : driveFileIcon(path, 16)}
                {naming ? (
                    <DriveNameField {...naming} place="row" />
                ) : (
                    <FileName
                        name={name}
                        className={cn("text-body text-foreground", LIFT.body)}
                    />
                )}
                {folderName && !view.page && !naming ? (
                    <span className="min-w-0 truncate text-label font-normal text-muted-foreground">
                        {folderName}
                    </span>
                ) : null}
            </span>
            {end}
        </div>
    )
}
