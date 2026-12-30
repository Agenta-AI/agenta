/** The one line above a running app: the first thing that needs the person. */
import {useT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"
import {Banner} from "@agenta/ui/composed"
import {ArrowsClockwiseIcon} from "@phosphor-icons/react"

import {AppErrorsBanner} from "./AppErrorsBanner"

export type AppNoticeState =
    | {kind: "errors"; errors: readonly [string, ...string[]]}
    | {kind: "changed"}
    | {kind: "stopped"}
    | {kind: "read-only"; onAllowEditing: () => void}

/** One at a time, in this order. */
export const pickNotice = ({
    errors,
    changed,
    stopped,
    onAllowEditing,
}: {
    errors: readonly string[]
    changed: boolean
    stopped: boolean
    /** Null: the line does not say "Read only". */
    onAllowEditing: (() => void) | null
}): AppNoticeState | null => {
    const [first, ...rest] = errors
    if (first !== undefined) return {kind: "errors", errors: [first, ...rest]}
    if (changed) return {kind: "changed"}
    if (stopped) return {kind: "stopped"}
    if (onAllowEditing) return {kind: "read-only", onAllowEditing}
    return null
}

function NoticeBanner({notice, onReload}: {notice: AppNoticeState; onReload: () => void}) {
    const t = useT(driveAppCatalog)
    const reload = {label: t("entityUi.driveApp.reload"), onSelect: onReload}
    switch (notice.kind) {
        case "errors":
            return <AppErrorsBanner errors={notice.errors} />
        case "changed":
            return (
                <Banner tone="info" icon={<ArrowsClockwiseIcon />} actions={[reload]}>
                    {t("entityUi.driveApp.filesChanged")}
                </Banner>
            )
        case "stopped":
            return (
                <Banner tone="warning" actions={[reload]}>
                    {t("entityUi.driveApp.navigationStopped")}
                </Banner>
            )
        case "read-only":
            return (
                <Banner
                    tone="neutral"
                    actions={[
                        {
                            label: t("entityUi.driveApp.allowEditing"),
                            onSelect: notice.onAllowEditing,
                        },
                    ]}
                >
                    {t("entityUi.driveApp.readOnly")}
                </Banner>
            )
    }
}

export const AppNotice = ({
    notice,
    onReload,
}: {
    notice: AppNoticeState | null
    onReload: () => void
}) =>
    notice ? (
        <div key={notice.kind} className="ag-fade-in shrink-0 px-4 pt-2">
            <NoticeBanner notice={notice} onReload={onReload} />
        </div>
    ) : null
