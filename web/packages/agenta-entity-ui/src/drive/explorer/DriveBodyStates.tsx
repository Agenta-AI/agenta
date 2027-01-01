import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {EmptyBlock} from "@agenta/ui/composed"
import {MagnifyingGlassIcon} from "@agenta/ui/icons"
import {FolderOpenIcon, HardDriveIcon} from "@phosphor-icons/react"

/** Why the explorer draws no entries. */
export type DriveEmptyReason =
    /** `ofChat`: the volume of a conversation, which the agent fills. */
    {kind: "volume"; ofChat: boolean} | {kind: "folder"} | {kind: "search"; query: string}

export function DriveEmpty({reason, canAdd}: {reason: DriveEmptyReason; canAdd: boolean}) {
    const t = useT(driveBrowserCatalog)
    const addHint = canAdd ? t("entityUi.driveBrowser.folderEmptyHint") : undefined
    switch (reason.kind) {
        case "volume":
            return (
                <EmptyBlock
                    icon={<HardDriveIcon aria-hidden />}
                    title={t("entityUi.driveBrowser.volumeEmpty")}
                    description={
                        reason.ofChat ? t("entityUi.driveBrowser.volumeEmptyHint") : addHint
                    }
                />
            )
        case "folder":
            return (
                <EmptyBlock
                    icon={<FolderOpenIcon aria-hidden />}
                    title={t("entityUi.driveBrowser.folderEmpty")}
                    description={addHint}
                />
            )
        case "search":
            return (
                <EmptyBlock
                    icon={<MagnifyingGlassIcon aria-hidden />}
                    title={t("entityUi.driveBrowser.noFilesMatch", {query: reason.query})}
                    description={t("entityUi.driveBrowser.tryAnotherName")}
                />
            )
    }
}

/** A banner above, or in place of, the entries. */
export const DriveBannerRow = ({children}: {children: ReactNode}) => (
    <div className="ag-pane-swap shrink-0 px-4 pt-2">{children}</div>
)
