import {useT} from "@agenta/i18n"
import versionCatalog from "@agenta/i18n/catalogs/playground.versionHistory"
import {ListRowSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewTitle} from "@agenta/ui/view-stack"

/** The rows alone, for a list that loads with its footer in place. */
export const VersionRowsSkeleton = () => (
    <div className="flex min-w-0 flex-col divide-x-0 divide-y divide-solid divide-border-muted rounded-lg border border-solid border-border">
        {[0, 1, 2, 3].map((index) => (
            <ListRowSkeleton key={index} index={index} lines={2} mark={false} end />
        ))}
    </div>
)

export const VersionHistorySkeleton = () => {
    const t = useT(versionCatalog)
    useViewTitle(t("playground.versionHistory.title"))
    return (
        <PaneBody>
            <div role="status" aria-busy aria-label={t("playground.versionHistory.loading")}>
                <VersionRowsSkeleton />
            </div>
        </PaneBody>
    )
}
