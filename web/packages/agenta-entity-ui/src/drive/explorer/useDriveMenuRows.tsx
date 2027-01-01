/** The rows of an entry's menu and of the open file's ···. */
import type {DriveTreeNode, MountUploadItem} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import type {PaneMenuItem} from "@agenta/ui/pane"
import {
    ArrowClockwiseIcon,
    ArrowSquareOutIcon,
    CopyIcon,
    DownloadSimpleIcon,
    PencilSimpleIcon,
    TrashIcon,
    XIcon,
} from "@phosphor-icons/react"

export interface DriveVerbs {
    open: (node: DriveTreeNode) => void
    download: (path: string, isFolder: boolean) => void
    copyPath: (path: string) => void
    /** False: a mount root, a read drive or a phone. Its menu offers no write. */
    canChange: (path: string) => boolean
    canRenameFolder: (node: DriveTreeNode) => boolean
    rename: (path: string, isFolder: boolean) => void
    remove: (path: string) => void
    retryUpload: (id: string) => void
    removeUpload: (id: string) => void
}

export function useDriveMenuRows(verbs: DriveVerbs) {
    const t = useT(driveBrowserCatalog, driveExplorerCatalog)

    const itemRows = (path: string, folder: {renames: boolean} | null): PaneMenuItem[] => {
        const rows: PaneMenuItem[] = [
            {
                key: "download",
                label: t("entityUi.driveExplorer.download"),
                icon: <DownloadSimpleIcon aria-hidden />,
                onSelect: () => verbs.download(path, folder !== null),
            },
            {
                key: "copy-path",
                label: t("entityUi.driveExplorer.copyPath"),
                icon: <CopyIcon aria-hidden />,
                onSelect: () => verbs.copyPath(path),
            },
        ]
        if (!verbs.canChange(path)) return rows
        return [
            ...rows,
            {
                key: "rename",
                label: t("entityUi.driveExplorer.rename"),
                icon: <PencilSimpleIcon aria-hidden />,
                // The API moves files only.
                disabledReason:
                    folder && !folder.renames
                        ? t("entityUi.driveBrowser.renameFilesOnly")
                        : undefined,
                takesFocus: true,
                onSelect: () => verbs.rename(path, folder !== null),
            },
            {
                key: "delete",
                label: t("entityUi.driveExplorer.delete"),
                icon: <TrashIcon aria-hidden />,
                tone: "destructive",
                onSelect: () => verbs.remove(path),
            },
        ]
    }
    const entryRows = (
        node: DriveTreeNode,
        upload: MountUploadItem | undefined,
    ): PaneMenuItem[] => {
        if (upload && upload.state.kind !== "done") {
            const remove: PaneMenuItem = {
                key: "remove",
                label: t("entityUi.driveBrowser.remove"),
                icon: <XIcon aria-hidden />,
                onSelect: () => verbs.removeUpload(upload.id),
            }
            if (upload.state.kind !== "failed") return [remove]
            return [
                {
                    key: "retry",
                    label: t("entityUi.driveBrowser.retry"),
                    icon: <ArrowClockwiseIcon aria-hidden />,
                    onSelect: () => verbs.retryUpload(upload.id),
                },
                remove,
            ]
        }
        return [
            {
                key: "open",
                label: t("entityUi.driveBrowser.open"),
                icon: <ArrowSquareOutIcon aria-hidden />,
                onSelect: () => verbs.open(node),
            },
            ...itemRows(node.path, node.isFolder ? {renames: verbs.canRenameFolder(node)} : null),
        ]
    }
    return {itemRows, entryRows}
}
