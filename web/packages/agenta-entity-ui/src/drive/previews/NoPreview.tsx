import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {DownloadSimpleIcon} from "@agenta/ui/icons"
import {Button} from "@agenta/ui/ui"

import {DriveFileInformation} from "../DriveFileInformation"
import {useDriveDownload} from "../driveFileSource"
import {driveFileIcon} from "../driveIcons"
import type {DriveOpenFile} from "../openFile"

/** "unreadable": the bytes came, and nothing can be drawn from them. */
export type NoPreviewReason = "kind" | "too-large" | "unreadable"

const useReasonText = (reason: NoPreviewReason): string => {
    const t = useT(drivePreviewCatalog)
    switch (reason) {
        case "kind":
            return t("entityUi.drivePreview.noPreview")
        case "too-large":
            return t("entityUi.drivePreview.tooLargeToPreview")
        case "unreadable":
            return t("entityUi.drivePreview.couldNotPreview")
    }
}

/** The file's icon, why it is not drawn, Download, and what is known about it. */
export const NoPreview = ({file, reason}: {file: DriveOpenFile; reason: NoPreviewReason}) => {
    const t = useT(drivePreviewCatalog)
    const text = useReasonText(reason)
    const download = useDriveDownload(file.mount, file.path)
    return (
        <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-4 mt-4 box-border flex h-40 flex-col items-center justify-center gap-2 rounded-lg bg-muted p-4 text-center text-label font-normal text-muted-foreground">
                {driveFileIcon(file.path, 48, "text-current")}
                {text}
            </div>
            <div className="px-4 pt-3 pb-1">
                <Button
                    variant="outline"
                    size="sm"
                    // Drawn at 28px, pressed at 44px on a phone.
                    className="relative in-data-[part-size=phone]:after:absolute in-data-[part-size=phone]:after:inset-x-0 in-data-[part-size=phone]:after:-inset-y-2 in-data-[part-size=phone]:after:content-['']"
                    onClick={download}
                >
                    <DownloadSimpleIcon />
                    {t("entityUi.drivePreview.download")}
                </Button>
            </div>
            <DriveFileInformation file={file} place="view" />
        </div>
    )
}
