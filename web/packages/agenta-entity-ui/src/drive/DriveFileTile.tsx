/** A file the chat names, as the one card row: kind, name, type and size, and Download. */
import {fileTypeLabel, humanSize, type ResolvedMountPath} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {CardRow, FileName, SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {DownloadSimple} from "@phosphor-icons/react"
import {useAtom} from "jotai"

import {driveFileIcon} from "./driveIcons"
import {useDriveSessionId} from "./driveSessionContext"
import {driveQuickLookAtomFamily} from "./quickLook"
import {useDriveFileDownload} from "./useDriveFileDownload"

const DownloadButton = ({name, target}: {name: string; target: ResolvedMountPath}) => {
    const t = useT(driveExplorerCatalog)
    const downloadFile = useDriveFileDownload()
    return (
        <SimpleTooltip title={t("entityUi.driveExplorer.download")}>
            <Button
                variant="ghost"
                size="icon-xs"
                className="relative text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover/card-row:opacity-100 [@media(hover:none)]:opacity-100"
                onClick={() => void downloadFile(target.mount, target.path)}
                aria-label={t("entityUi.driveExplorer.downloadName", {name})}
            >
                <DownloadSimple size={14} />
            </Button>
        </SimpleTooltip>
    )
}

export function DriveFileTile({
    path,
    size,
    target,
}: {
    path: string
    size?: number | null
    target?: ResolvedMountPath | null
}) {
    const t = useT(driveExplorerCatalog)
    const [quickLook, openQuickLook] = useAtom(driveQuickLookAtomFamily(useDriveSessionId() ?? ""))
    const name = path.split("/").pop() ?? path
    return (
        <CardRow
            icon={driveFileIcon(path, 16, "text-current")}
            title={<FileName name={name} />}
            detail={
                <span className="flex gap-2">
                    <span>{fileTypeLabel(path)}</span>
                    {size != null ? <span>{humanSize(size)}</span> : null}
                </span>
            }
            onOpen={() => openQuickLook({path})}
            openLabel={t("entityUi.driveExplorer.openName", {name})}
            current={quickLook?.path === path}
            end={target ? <DownloadButton name={name} target={target} /> : null}
        />
    )
}
