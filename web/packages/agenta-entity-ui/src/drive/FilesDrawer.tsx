/** The Files drawer: a controlled shell with its own bar over the {@link DriveExplorer}. */
import {useState} from "react"

import type {DriveId, DroppedFile, SessionDriveData} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import driveRailCatalog from "@agenta/i18n/catalogs/entityUi.driveRail"
import {PaneIconButton, PaneLayoutProvider, type PaneLayout} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Sheet, SheetContent, SheetTitle} from "@agenta/ui/ui"
import {ArrowsInSimpleIcon, ArrowsOutSimpleIcon, XIcon} from "@phosphor-icons/react"

import {LazyDriveExplorer} from "./lazyDriveExplorer"
import {useDriveGeneration} from "./useDriveGeneration"

const WIDTH = {normal: 960, wide: "clamp(960px, 92vw, 1800px)"} as const
const PAGE: PaneLayout = {kind: "page"}
const PHONE: PaneLayout = {kind: "phone"}

export interface FilesDrawerProps {
    open: boolean
    onClose: () => void
    /** The resolved (summary) drive: the explorer loads each folder from it. */
    drive: SessionDriveData
    /** Raw ids for the ··· menu. */
    driveIds?: readonly DriveId[]
    /** Open this path; while open, a new one opens too (a chat link). */
    initialPath?: string | null
    /** Bump to open the same `initialPath` again. */
    initialPathSeq?: number
    /** A path known to be a folder before its level loads. */
    folderHint?: string | null
    /** Files that wait for a folder; the host owns the list. */
    stagedFiles?: DroppedFile[]
    onStagedChange?: (files: DroppedFile[]) => void
}

export function FilesDrawer({
    open,
    onClose,
    drive,
    driveIds,
    initialPath,
    initialPathSeq,
    folderHint,
    stagedFiles,
    onStagedChange,
}: FilesDrawerProps) {
    const t = useT(driveRailCatalog, driveExplorerCatalog)
    const phone = useIsPhone()
    const [wide, setWide] = useState(false)
    // Each open starts at the normal width.
    if (wide && !open) setWide(false)
    const generation = useDriveGeneration(drive.mount?.id)
    const title = t("entityUi.driveRail.files")
    return (
        <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <SheetContent
                side="right"
                className="ag-drawer-elevated gap-0"
                style={
                    phone
                        ? {width: "100%", maxWidth: "none"}
                        : {width: wide ? WIDTH.wide : WIDTH.normal, maxWidth: "calc(100% - 1rem)"}
                }
            >
                {phone ? (
                    <SheetTitle className="sr-only">{title}</SheetTitle>
                ) : (
                    <div className="box-border flex h-12 shrink-0 items-center gap-0.5 border-0 border-b border-solid border-border-muted pl-4 pr-3">
                        <SheetTitle className="flex-1 text-body font-medium">{title}</SheetTitle>
                        <PaneIconButton
                            label={
                                wide
                                    ? t("entityUi.driveExplorer.collapseDrawer")
                                    : t("entityUi.driveExplorer.expandDrawer")
                            }
                            pressed={wide}
                            onClick={() => setWide(!wide)}
                        >
                            {wide ? (
                                <ArrowsInSimpleIcon aria-hidden />
                            ) : (
                                <ArrowsOutSimpleIcon aria-hidden />
                            )}
                        </PaneIconButton>
                        <PaneIconButton
                            label={t("entityUi.driveExplorer.close")}
                            onClick={onClose}
                        >
                            <XIcon aria-hidden />
                        </PaneIconButton>
                    </div>
                )}
                <div className="min-h-0 flex-1 overflow-hidden rounded-[inherit] text-foreground">
                    <PaneLayoutProvider layout={phone ? PHONE : PAGE}>
                        <LazyDriveExplorer
                            key={generation}
                            drive={drive}
                            initialPath={initialPath}
                            initialPathSeq={initialPathSeq}
                            folderHint={folderHint}
                            parent={phone ? {label: title, onOpen: onClose} : undefined}
                            driveIds={driveIds}
                            stagedFiles={stagedFiles}
                            onStagedChange={onStagedChange}
                        />
                    </PaneLayoutProvider>
                </div>
            </SheetContent>
        </Sheet>
    )
}
