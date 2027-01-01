import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {SimpleTooltip} from "@agenta/ui/composed"

import type {DriveEntryMeta} from "./useDriveEntry"

/** The words of an entry's meta; the place around them sets the size and the tone. */
export function EntryMeta({meta}: {meta: DriveEntryMeta}) {
    const t = useT(driveBrowserCatalog)
    switch (meta.kind) {
        case "text":
            return <>{meta.text}</>
        case "temporary":
            return (
                <SimpleTooltip title={t("entityUi.driveBrowser.onlyInThisConversation")}>
                    <span>{t("entityUi.driveBrowser.temporary")}</span>
                </SimpleTooltip>
            )
        case "upload":
            switch (meta.state.kind) {
                case "waiting":
                    return <>{t("entityUi.driveBrowser.waiting")}</>
                case "uploading":
                    return <>{Math.round(meta.state.percent)}%</>
                case "failed":
                    return (
                        <SimpleTooltip title={meta.state.message}>
                            <span className="text-destructive">
                                {t("entityUi.driveBrowser.failed")}
                            </span>
                        </SimpleTooltip>
                    )
            }
    }
}
