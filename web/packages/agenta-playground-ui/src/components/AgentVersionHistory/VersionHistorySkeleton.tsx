import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import versionCatalog from "@agenta/i18n/catalogs/playground.versionHistory"
import {ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody, PaneFooter, useIsPanePhone} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

/** The rows alone, for a list that loads with its footer in place. */
export const VersionRowsSkeleton = () => (
    <ListGroupSkeleton rows={4} lines={2} mark={false} end="short" />
)

/** The list before its code is there, with the footer in place. */
export const VersionHistorySkeleton = ({nav}: Pick<ViewProps<unknown>, "nav">) => {
    const t = useT(versionCatalog, commonCatalog)
    useViewTitle(t("playground.versionHistory.title"))
    return (
        <>
            <PaneBody>
                <div role="status" aria-busy aria-label={t("playground.versionHistory.loading")}>
                    <VersionRowsSkeleton />
                </div>
            </PaneBody>
            {useIsPanePhone() ? null : (
                <PaneFooter>
                    <Button variant="ghost" onClick={nav.cancel}>
                        {t("common.cancel")}
                    </Button>
                    <Button disabled>{t("playground.versionHistory.revert")}</Button>
                </PaneFooter>
            )}
        </>
    )
}
