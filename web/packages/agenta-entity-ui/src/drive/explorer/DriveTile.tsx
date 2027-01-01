import {type DriveTreeNode, nameOf, parentOf, type SessionDriveData} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {DotsIcon} from "@agenta/ui/icons"
import {cn, Progress} from "@agenta/ui/ui"

import {driveFileIcon, DriveFolderIcon} from "../driveIcons"

import {DriveNameField, type DriveNameFieldProps} from "./DriveNameField"
import {DriveTilePicture} from "./DriveTilePicture"
import {EntryMeta} from "./EntryMeta"
import {MiddleName} from "./MiddleName"
import {useDriveEntry} from "./useDriveEntry"

const TILE =
    "box-border flex h-full w-full flex-col items-center rounded-md p-2 text-center relative"
const PICTURE = "mb-1.5 flex h-14 w-full shrink-0 items-center justify-center"
const PADDING = 16

/** An entry that is being made: its mark and the name field. */
export function DriveDraftTile({
    item,
    field,
}: {
    item: "folder" | "file"
    field: DriveNameFieldProps
}) {
    return (
        <div className={TILE}>
            <span className={PICTURE}>
                {item === "folder" ? (
                    <DriveFolderIcon size={48} />
                ) : (
                    driveFileIcon(field.initial, 40)
                )}
            </span>
            <DriveNameField {...field} place="tile" />
        </div>
    )
}

export function DriveTile({
    node,
    drive,
    width,
    tabbable,
}: {
    node: DriveTreeNode
    drive: Pick<SessionDriveData, "resolveMount">
    width: number
    tabbable: boolean
}) {
    const t = useT(driveBrowserCatalog, driveExplorerCatalog)
    const {view, meta, selected, dropTarget, naming, dimmed, onMore, entryProps} = useDriveEntry(
        node,
        tabbable,
    )
    const {path, name, isFolder} = node
    const upload = meta.kind === "upload" ? meta : null
    const at = isFolder || upload ? null : drive.resolveMount(path)
    return (
        <div
            {...entryProps}
            className={cn(
                TILE,
                "ag-menu-row group/entry cursor-default select-none focus-ring-inset",
                view.touch && "cursor-pointer active:bg-accent",
                (selected || dropTarget) && "!bg-selected",
                dropTarget && "shadow-[inset_0_0_0_1px_var(--border-strong)]",
            )}
        >
            <span
                role="gridcell"
                className={cn("flex w-full flex-col items-center", dimmed && "opacity-60")}
            >
                <span className={PICTURE}>
                    {isFolder ? (
                        <DriveFolderIcon size={48} />
                    ) : at ? (
                        <DriveTilePicture
                            mount={at.mount}
                            path={at.path}
                            size={node.size ?? 0}
                            modifiedAt={node.modifiedAt}
                        />
                    ) : (
                        driveFileIcon(path, 40)
                    )}
                </span>
                {naming ? (
                    <DriveNameField {...naming} place="tile" />
                ) : (
                    <>
                        <MiddleName
                            name={name}
                            width={width - PADDING}
                            fontSize={view.touch ? 13 : 12}
                            className="whitespace-nowrap text-meta leading-4.5 text-foreground"
                        />
                        {upload?.state.kind === "uploading" ? (
                            <Progress
                                percent={upload.state.percent}
                                size="small"
                                showInfo={false}
                                strokeColor="var(--foreground)"
                                aria-label={t("entityUi.driveBrowser.uploadingName", {name})}
                                className="mb-1.5 mt-1 w-12 [&_[data-slot=progress-track]]:h-1"
                            />
                        ) : null}
                        <span className="max-w-full truncate text-meta leading-4 in-data-[phone-scale]:leading-4.5 text-muted-foreground">
                            {view.searching ? (
                                nameOf(parentOf(path)) || t("entityUi.driveExplorer.allFiles")
                            ) : (
                                <EntryMeta meta={meta} />
                            )}
                        </span>
                    </>
                )}
            </span>
            {view.touch || naming ? null : (
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t("entityUi.driveBrowser.moreActionsFor", {name})}
                    onClick={onMore}
                    onDoubleClick={(event) => event.stopPropagation()}
                    className="pointer-events-none absolute right-1 top-1 flex size-control-xs cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground opacity-0 hover:text-foreground group-hover/entry:pointer-events-auto group-hover/entry:opacity-100"
                >
                    <DotsIcon aria-hidden className="size-4" />
                </button>
            )}
        </div>
    )
}
