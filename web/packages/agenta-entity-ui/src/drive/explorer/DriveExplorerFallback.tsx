import {useDriveViewMode} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {PaneViewHeader, usePaneLayout} from "@agenta/ui/pane"

import {DriveSkeleton} from "./DriveSkeleton"

/** The explorer while its code or its drive loads: the same bar and the same skeleton. */
export function DriveExplorerFallback({onBack}: {onBack?: () => void}) {
    const t = useT(driveExplorerCatalog)
    const layout = usePaneLayout()
    const view = useDriveViewMode()
    const phone = layout.kind === "phone"
    return (
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col">
            <PaneViewHeader
                crumbs={[
                    {
                        key: "root",
                        title: phone
                            ? {kind: "text", text: t("entityUi.driveExplorer.allFiles")}
                            : {kind: "loading"},
                    },
                ]}
                width={layout.kind === "page" ? "fill" : "column"}
                onBack={phone ? onBack : undefined}
            />
            <DriveSkeleton view={view} page={layout.kind === "page"} touch={phone} />
        </div>
    )
}
